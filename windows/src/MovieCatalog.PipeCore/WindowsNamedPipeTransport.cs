using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.CompilerServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

[assembly: InternalsVisibleTo("MovieCatalog.Tests")]

namespace MovieCatalog.PipeCore
{
    public sealed class PipeCommandResponse
    {
        public bool Ok { get; set; }
        public string Code { get; set; }
        public string Error { get; set; }
        public IDictionary<string, object> Data { get; set; }
    }

    public sealed class WindowsNamedPipeServer : IDisposable
    {
        private readonly string _pipeName;
        private readonly PipeSecurityOptions _securityOptions;
        private readonly Func<ValidatedPipeRequest, CancellationToken, Task<PipeCommandResponse>> _handler;
        private readonly Action<string> _log;
        private readonly SecurityIdentifier _serverSid;
        private readonly SemaphoreSlim _concurrencyGate = new SemaphoreSlim(1, 1);
        private CancellationTokenSource _cts;
        private Task _acceptLoop;
        private bool _disposed;
        internal Func<WindowsIdentity, PipeAuthorizationResult> AuthorizerForTest { get; set; }

        public WindowsNamedPipeServer(
            string pipeName,
            Func<ValidatedPipeRequest, CancellationToken, Task<PipeCommandResponse>> handler,
            PipeSecurityOptions securityOptions = null,
            Action<string> log = null)
        {
            if (string.IsNullOrWhiteSpace(pipeName)) throw new ArgumentException("Pipe name required.", "pipeName");
            if (handler == null) throw new ArgumentNullException("handler");

            _pipeName = pipeName.Trim();
            _handler = handler;
            _securityOptions = securityOptions ?? new PipeSecurityOptions();
            _log = log ?? (_ => { });
            using (var current = WindowsIdentity.GetCurrent())
            {
                _serverSid = current.User;
            }
        }

        public void Start()
        {
            if (_disposed) throw new ObjectDisposedException("WindowsNamedPipeServer");
            if (_cts != null) return;

            _cts = new CancellationTokenSource();

            // Verify ownership of the first pipe instance synchronously before returning
            var pipeSecurity = NamedPipeSecurity.BuildPipeSecurity(_securityOptions);
            NamedPipeServerStream firstStream = Win32NativePipe.CreateHardenedServerInstance(_pipeName, pipeSecurity, true, 8);
            _acceptLoop = Task.Run(() => AcceptLoopAsync(firstStream, pipeSecurity, _cts.Token));
        }

        private async Task AcceptLoopAsync(NamedPipeServerStream initialStream, PipeSecurity pipeSecurity, CancellationToken ct)
        {
            NamedPipeServerStream pendingStream = initialStream;
            while (!ct.IsCancellationRequested)
            {
                if (pendingStream == null)
                {
                    try
                    {
                        pendingStream = Win32NativePipe.CreateHardenedServerInstance(_pipeName, pipeSecurity, false, 8);
                    }
                    catch (Exception ex)
                    {
                        if (ct.IsCancellationRequested) break;
                        _log("NamedPipe listen error: " + ex.Message);
                        await Task.Delay(250, ct).ConfigureAwait(false);
                        continue;
                    }
                }

                NamedPipeServerStream connected = null;
                try
                {
                    await pendingStream.WaitForConnectionAsync(ct).ConfigureAwait(false);
                    connected = pendingStream;
                    pendingStream = null;
                }
                catch (OperationCanceledException)
                {
                    if (pendingStream != null) pendingStream.Dispose();
                    break;
                }
                catch (Exception ex)
                {
                    if (pendingStream != null) pendingStream.Dispose();
                    pendingStream = null;
                    _log("NamedPipe WaitForConnection error: " + ex.Message);
                    continue;
                }

                // Handle connection asynchronously so accept loop stays responsive
                Task clientTask = Task.Run(() => HandleClientAsync(connected, ct));
                if (clientTask.IsFaulted)
                {
                    _log("NamedPipe client task faulted immediately.");
                }
            }
        }

        private async Task HandleClientAsync(NamedPipeServerStream stream, CancellationToken ct)
        {
            using (stream)
            {
                try
                {
                    // Authenticate and verify client's Windows identity on server side
                    PipeAuthorizationResult authResult = null;
                    stream.RunAsClient(() =>
                    {
                        using (var clientIdentity = WindowsIdentity.GetCurrent())
                        {
                            authResult = AuthorizerForTest != null
                                ? AuthorizerForTest(clientIdentity)
                                : NamedPipeSecurity.AuthorizeClientIdentity(clientIdentity, _serverSid, _securityOptions);
                        }
                    });

                    uint clientPid = Win32NativePipe.TryGetClientProcessId(stream);
                    if (authResult == null || !authResult.IsAuthorized)
                    {
                        string reason = authResult != null ? authResult.Reason : "Unauthorized client.";
                        _log("NamedPipe client denied: " + reason);
                        byte[] denyBytes = PipeProtocol.BuildErrorResponseBytes("UNAUTHORIZED", reason);
                        await PipeProtocol.WriteFrameAsync(stream, denyBytes, PipeProtocol.MaxResponseBytes, PipeProtocol.WriteTimeoutMs, ct).ConfigureAwait(false);
                        return;
                    }

                    if (clientPid == 0)
                    {
                        _log("NamedPipe client denied: missing local client PID.");
                        byte[] denyBytes = PipeProtocol.BuildErrorResponseBytes("UNAUTHORIZED", "Local client verification failed.");
                        await PipeProtocol.WriteFrameAsync(stream, denyBytes, PipeProtocol.MaxResponseBytes, PipeProtocol.WriteTimeoutMs, ct).ConfigureAwait(false);
                        return;
                    }

                    // Process requests cleanly while client stays connected
                    while (!ct.IsCancellationRequested && stream.IsConnected)
                    {
                        byte[] reqBytes;
                        try
                        {
                            reqBytes = await PipeProtocol.ReadFrameAsync(stream, PipeProtocol.MaxRequestBytes, PipeProtocol.ReadTimeoutMs, ct).ConfigureAwait(false);
                        }
                        catch (PipeFrameException frameEx)
                        {
                            byte[] errBytes = PipeProtocol.BuildErrorResponseBytes(frameEx.ErrorCode, frameEx.Message);
                            await PipeProtocol.WriteFrameAsync(stream, errBytes, PipeProtocol.MaxResponseBytes, PipeProtocol.WriteTimeoutMs, ct).ConfigureAwait(false);
                            break;
                        }

                        if (reqBytes == null)
                        {
                            break; // Clean disconnect
                        }

                        PipeValidationResult validation = PipeProtocol.ValidateRequestBytes(reqBytes);
                        if (!validation.IsValid)
                        {
                            byte[] invalidBytes = PipeProtocol.BuildErrorResponseBytes(
                                validation.ErrorCode,
                                validation.ErrorMessage,
                                validation.RequestId);
                            await PipeProtocol.WriteFrameAsync(stream, invalidBytes, PipeProtocol.MaxResponseBytes, PipeProtocol.WriteTimeoutMs, ct).ConfigureAwait(false);
                            continue;
                        }

                        byte[] respBytes;
                        if (string.Equals(validation.Request.Command, PipeProtocol.CmdPing, StringComparison.Ordinal))
                        {
                            var pingData = new Dictionary<string, object>(StringComparer.Ordinal)
                            {
                                { "alive", true },
                                { "timestampUtc", DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) }
                            };
                            respBytes = PipeProtocol.BuildSuccessResponseBytes(
                                validation.Request.Command,
                                validation.Request.RequestId,
                                pingData);
                        }
                        else
                        {
                            // Serialize handler invocations to avoid shared-state corruption
                            await _concurrencyGate.WaitAsync(ct).ConfigureAwait(false);
                            PipeCommandResponse cmdResp;
                            try
                            {
                                cmdResp = await _handler(validation.Request, ct).ConfigureAwait(false);
                            }
                            finally
                            {
                                _concurrencyGate.Release();
                            }

                            if (cmdResp != null && cmdResp.Ok)
                            {
                                respBytes = PipeProtocol.BuildSuccessResponseBytes(
                                    validation.Request.Command,
                                    validation.Request.RequestId,
                                    cmdResp.Data);
                            }
                            else
                            {
                                respBytes = PipeProtocol.BuildErrorResponseBytes(
                                    cmdResp != null ? cmdResp.Code : "INTERNAL_ERROR",
                                    cmdResp != null ? cmdResp.Error : "Service telemetry unavailable.",
                                    validation.Request.RequestId,
                                    validation.Request.Command);
                            }
                        }

                        await PipeProtocol.WriteFrameAsync(stream, respBytes, PipeProtocol.MaxResponseBytes, PipeProtocol.WriteTimeoutMs, ct).ConfigureAwait(false);
                    }
                }
                catch (OperationCanceledException)
                {
                    // Shutting down cleanly
                }
                catch (IOException)
                {
                    // Client disconnected abruptly; ignore safely
                }
                catch (ObjectDisposedException)
                {
                    // Stream closed
                }
                catch (Exception ex)
                {
                    _log("NamedPipe client handler error: " + ex.Message);
                }
            }
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            if (_cts != null)
            {
                try { _cts.Cancel(); } catch { }
            }
            if (_acceptLoop != null)
            {
                try { _acceptLoop.Wait(1500); } catch { }
            }
            if (_cts != null)
            {
                _cts.Dispose();
                _cts = null;
            }
            _concurrencyGate.Dispose();
        }
    }

    public sealed class PipeClientResult
    {
        public bool PipeAvailable { get; set; }
        public bool Ok { get; set; }
        public string Code { get; set; }
        public string Error { get; set; }
        public Dictionary<string, object> Data { get; set; }
    }

    public sealed class WindowsNamedPipeClient
    {
        private readonly string _pipeName;
        private readonly int _connectTimeoutMs;

        public WindowsNamedPipeClient(string pipeName = PipeProtocol.DefaultPipeName, int connectTimeoutMs = PipeProtocol.ConnectTimeoutMs)
        {
            _pipeName = string.IsNullOrWhiteSpace(pipeName) ? PipeProtocol.DefaultPipeName : pipeName.Trim();
            _connectTimeoutMs = connectTimeoutMs > 0 ? connectTimeoutMs : PipeProtocol.ConnectTimeoutMs;
        }

        public async Task<PipeClientResult> SendCommandAsync(string command, CancellationToken ct = default(CancellationToken))
        {
            byte[] reqBytes = PipeProtocol.BuildRequestBytes(command, Guid.NewGuid().ToString("N"));
            return await SendRawRequestAsync(reqBytes, ct).ConfigureAwait(false);
        }

        public async Task<PipeClientResult> SendRawRequestAsync(byte[] rawPayloadBytes, CancellationToken ct = default(CancellationToken))
        {
            using (var client = new NamedPipeClientStream(
                ".",
                _pipeName,
                PipeDirection.InOut,
                PipeOptions.Asynchronous,
                TokenImpersonationLevel.Identification))
            {
                try
                {
                    await client.ConnectAsync(_connectTimeoutMs, ct).ConfigureAwait(false);
                }
                catch (TimeoutException)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = false,
                        Ok = false,
                        Code = "PIPE_UNAVAILABLE",
                        Error = "Service Named Pipe is unavailable (connect timeout)."
                    };
                }
                catch (UnauthorizedAccessException ex)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = false,
                        Code = "UNAUTHORIZED",
                        Error = "Access to service Named Pipe was denied: " + ex.Message
                    };
                }
                catch (IOException ex)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = false,
                        Ok = false,
                        Code = "PIPE_UNAVAILABLE",
                        Error = "Service Named Pipe is unavailable: " + ex.Message
                    };
                }

                try
                {
                    await PipeProtocol.WriteFrameAsync(client, rawPayloadBytes, PipeProtocol.MaxRequestBytes, PipeProtocol.WriteTimeoutMs, ct).ConfigureAwait(false);
                    byte[] respBytes = await PipeProtocol.ReadFrameAsync(client, PipeProtocol.MaxResponseBytes, PipeProtocol.ReadTimeoutMs, ct).ConfigureAwait(false);
                    if (respBytes == null)
                    {
                        return new PipeClientResult
                        {
                            PipeAvailable = true,
                            Ok = false,
                            Code = "DISCONNECTED",
                            Error = "Service closed pipe before replying."
                        };
                    }

                    string json = Encoding.UTF8.GetString(respBytes);
                    Dictionary<string, object> obj = PipeJson.ParseObject(json);

                    object okObj;
                    bool ok = obj.TryGetValue("ok", out okObj) && okObj is bool && (bool)okObj;

                    object codeObj;
                    string code = obj.TryGetValue("code", out codeObj) ? (codeObj as string ?? string.Empty) : string.Empty;

                    object errObj;
                    string err = obj.TryGetValue("error", out errObj) ? (errObj as string ?? string.Empty) : string.Empty;

                    object dataObj;
                    var dataDict = obj.TryGetValue("data", out dataObj) ? (dataObj as Dictionary<string, object>) : null;

                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = ok,
                        Code = code,
                        Error = err,
                        Data = dataDict
                    };
                }
                catch (PipeFrameException ex)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = false,
                        Code = ex.ErrorCode,
                        Error = ex.Message
                    };
                }
                catch (UnauthorizedAccessException ex)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = false,
                        Code = "UNAUTHORIZED",
                        Error = "Access to service Named Pipe was denied: " + ex.Message
                    };
                }
                catch (IOException ex)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = false,
                        Code = "IO_ERROR",
                        Error = ex.Message
                    };
                }
                catch (OperationCanceledException)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = false,
                        Code = "TIMEOUT",
                        Error = "Named Pipe operation timed out."
                    };
                }
                catch (PipeJsonException ex)
                {
                    return new PipeClientResult
                    {
                        PipeAvailable = true,
                        Ok = false,
                        Code = "INVALID_RESPONSE",
                        Error = ex.Message
                    };
                }
            }
        }
    }
}
