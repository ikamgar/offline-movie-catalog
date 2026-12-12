using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using MovieCatalog.PipeCore;

namespace MovieCatalog.PipeHost
{
    internal static class Program
    {
        private static readonly ConcurrentDictionary<string, TaskCompletionSource<Dictionary<string, object>>> Pending =
            new ConcurrentDictionary<string, TaskCompletionSource<Dictionary<string, object>>>(StringComparer.Ordinal);
        private static readonly object StdoutLock = new object();
        private static TextWriter _bridgeOut;
        private static long _nextSeq;

        private static int Main()
        {
            var utf8NoBom = new UTF8Encoding(false);
            TextReader bridgeIn;
            try
            {
                // Avoid Console.InputEncoding/OutputEncoding setters in .NET Framework 4.8:
                // in Session 0 services without an attached console, SetConsoleCP/SetConsoleOutputCP
                // can throw IOException (invalid handle) even when stdio is redirected to pipes.
                bridgeIn = new StreamReader(Console.OpenStandardInput(), utf8NoBom, false, 4096, leaveOpen: true);
                _bridgeOut = new StreamWriter(Console.OpenStandardOutput(), utf8NoBom, 4096, leaveOpen: true) { AutoFlush = true };
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[PipeHost] Failed to open stdio streams: " + ex);
                return 1;
            }

            string pipeName = Environment.GetEnvironmentVariable("PIPE_NAME");
            if (string.IsNullOrWhiteSpace(pipeName))
            {
                pipeName = PipeProtocol.DefaultPipeName;
            }
            pipeName = pipeName.Trim();

            try
            {
                using (bridgeIn)
                using (_bridgeOut)
                using (var shutdownCts = new CancellationTokenSource())
                {
                    WindowsNamedPipeServer pipeServer = null;
                    try
                    {
                        pipeServer = new WindowsNamedPipeServer(
                            pipeName,
                            (req, ct) => ForwardToNodeBridgeAsync(req, ct),
                            new PipeSecurityOptions(),
                            msg => Console.Error.WriteLine("[PipeHost] " + msg));
                        pipeServer.Start();
                    }
                    catch (Exception ex)
                    {
                        Console.Error.WriteLine("[PipeHost] Failed to start Named Pipe '" + pipeName + "': " + ex);
                        if (pipeServer != null) pipeServer.Dispose();
                        return 1;
                    }

                    // Read replies from server.js; exit immediately on EOF so no orphan survives
                    var stdinThread = new Thread(() =>
                    {
                        try
                        {
                            string line;
                            while ((line = bridgeIn.ReadLine()) != null)
                            {
                                if (string.IsNullOrWhiteSpace(line)) continue;
                                try
                                {
                                    Dictionary<string, object> msg = PipeJson.ParseObject(line);
                                    object idObj;
                                    string id = msg.TryGetValue("id", out idObj) ? idObj as string : null;
                                    if (!string.IsNullOrEmpty(id))
                                    {
                                        TaskCompletionSource<Dictionary<string, object>> tcs;
                                        if (Pending.TryRemove(id, out tcs))
                                        {
                                            tcs.TrySetResult(msg);
                                        }
                                    }
                                }
                                catch
                                {
                                    // Ignore malformed bridge line defensively
                                }
                            }
                        }
                        catch (Exception ex)
                        {
                            Console.Error.WriteLine("[PipeHost] Stdin reader error: " + ex.Message);
                        }
                        finally
                        {
                            try { shutdownCts.Cancel(); } catch { }
                        }
                    })
                    {
                        IsBackground = true,
                        Name = "PipeBridgeStdinReader"
                    };
                    stdinThread.Start();

                    try
                    {
                        shutdownCts.Token.WaitHandle.WaitOne();
                    }
                    finally
                    {
                        foreach (var kv in Pending)
                        {
                            TaskCompletionSource<Dictionary<string, object>> tcs;
                            if (Pending.TryRemove(kv.Key, out tcs))
                            {
                                tcs.TrySetCanceled();
                            }
                        }
                        pipeServer.Dispose();
                    }
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[PipeHost] Unhandled host error: " + ex);
                return 1;
            }

            return 0;
        }

        private static async Task<PipeCommandResponse> ForwardToNodeBridgeAsync(ValidatedPipeRequest req, CancellationToken ct)
        {
            string id = Interlocked.Increment(ref _nextSeq).ToString();
            var tcs = new TaskCompletionSource<Dictionary<string, object>>(TaskCreationOptions.RunContinuationsAsynchronously);
            Pending[id] = tcs;

            try
            {
                var bridgeReq = new Dictionary<string, object>(StringComparer.Ordinal)
                {
                    { "id", id },
                    { "command", req.Command }
                };
                string jsonLine = PipeJson.Serialize(bridgeReq);
                lock (StdoutLock)
                {
                    _bridgeOut.WriteLine(jsonLine);
                    _bridgeOut.Flush();
                }

                using (var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
                {
                    timeoutCts.CancelAfter(1500);
                    var delayTask = Task.Delay(1500, timeoutCts.Token);
                    Task completed = await Task.WhenAny(tcs.Task, delayTask).ConfigureAwait(false);
                    if (completed != tcs.Task)
                    {
                        return new PipeCommandResponse
                        {
                            Ok = false,
                            Code = "BRIDGE_TIMEOUT",
                            Error = "Service status bridge timed out."
                        };
                    }
                }

                Dictionary<string, object> reply = await tcs.Task.ConfigureAwait(false);
                object okObj;
                bool ok = reply.TryGetValue("ok", out okObj) && okObj is bool && (bool)okObj;

                object dataObj;
                var data = reply.TryGetValue("data", out dataObj) ? dataObj as Dictionary<string, object> : null;

                object codeObj;
                string code = reply.TryGetValue("code", out codeObj) ? (codeObj as string ?? string.Empty) : string.Empty;

                object errObj;
                string error = reply.TryGetValue("error", out errObj) ? (errObj as string ?? string.Empty) : string.Empty;

                return new PipeCommandResponse
                {
                    Ok = ok,
                    Code = code,
                    Error = error,
                    Data = data
                };
            }
            catch (OperationCanceledException)
            {
                return new PipeCommandResponse
                {
                    Ok = false,
                    Code = "SHUTTING_DOWN",
                    Error = "Service is shutting down."
                };
            }
            finally
            {
                TaskCompletionSource<Dictionary<string, object>> removed;
                Pending.TryRemove(id, out removed);
            }
        }
    }
}
