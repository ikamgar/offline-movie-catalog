using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Net.Http;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;
using MovieCatalog.PipeCore;

namespace MovieCatalog.Tray.Core
{
    public enum ScmServiceState
    {
        Unknown = 0,
        NotInstalled,
        Stopped,
        StartPending,
        Running,
        StopPending,
        Paused,
        PausePending,
        ContinuePending,
        Error
    }

    public sealed class ScmQueryResult
    {
        public ScmServiceState State { get; set; }
        public string ErrorMessage { get; set; }
    }

    public sealed class ServiceMenuAvailability
    {
        public bool CanStart { get; set; }
        public bool CanStop { get; set; }
        public bool CanRestart { get; set; }
        public bool IsPending { get; set; }
    }

    public sealed class ServiceOperationResult
    {
        public bool Success { get; set; }
        public ScmServiceState FinalState { get; set; }
        public string Message { get; set; }
    }

    public sealed class TrayStatusSnapshot
    {
        public string ServiceName { get; set; }
        public ScmServiceState ScmState { get; set; }
        public bool AppReady { get; set; }
        public bool Reconciling { get; set; }
        public bool PipeAvailable { get; set; }
        public string StatusSummary { get; set; }
        public string ReadinessSummary { get; set; }
        public string LocalUrl { get; set; }
        public int Port { get; set; }
        public string Version { get; set; }
        public long MoviesCount { get; set; }
        public long GamesCount { get; set; }
        public long OrdersCount { get; set; }
        public long WsClients { get; set; }
        public string LogDir { get; set; }
        public string LastError { get; set; }
        public IReadOnlyList<LanEndpoint> LanUrls { get; set; }
        public ServiceMenuAvailability MenuAvailability { get; set; }
        public DateTime RefreshedAtLocal { get; set; }
    }

    public interface IServiceControlBackend
    {
        Task<ScmQueryResult> QueryStatusAsync(string serviceName, CancellationToken ct);
        Task StartAsync(string serviceName, CancellationToken ct);
        Task StopAsync(string serviceName, CancellationToken ct);
    }

    public interface IHttpReadinessProbe
    {
        Task<bool> IsReadyAsync(string localUrl, CancellationToken ct);
    }

    public interface IPipeTelemetryClient
    {
        Task<PipeClientResult> GetStatusAsync(CancellationToken ct);
        Task<PipeClientResult> GetDiagnosticsSummaryAsync(CancellationToken ct);
    }

    public sealed class WindowsServiceBackend : IServiceControlBackend
    {
        public Task<ScmQueryResult> QueryStatusAsync(string serviceName, CancellationToken ct)
        {
            return Task.Run(() =>
            {
                ct.ThrowIfCancellationRequested();
                try
                {
                    using (var sc = new ServiceController(serviceName))
                    {
                        sc.Refresh();
                        return new ScmQueryResult
                        {
                            State = ServiceStateMapper.FromServiceControllerStatus(sc.Status),
                            ErrorMessage = string.Empty
                        };
                    }
                }
                catch (InvalidOperationException ex)
                {
                    if (IsServiceNotFoundException(ex))
                    {
                        return new ScmQueryResult
                        {
                            State = ScmServiceState.NotInstalled,
                            ErrorMessage = "Service '" + serviceName + "' is not installed in Windows SCM."
                        };
                    }
                    return new ScmQueryResult
                    {
                        State = ScmServiceState.Error,
                        ErrorMessage = FormatScmException(ex)
                    };
                }
                catch (Exception ex)
                {
                    return new ScmQueryResult
                    {
                        State = ScmServiceState.Error,
                        ErrorMessage = FormatScmException(ex)
                    };
                }
            }, ct);
        }

        public Task StartAsync(string serviceName, CancellationToken ct)
        {
            return Task.Run(() =>
            {
                ct.ThrowIfCancellationRequested();
                using (var sc = new ServiceController(serviceName))
                {
                    sc.Refresh();
                    if (sc.Status == ServiceControllerStatus.Running || sc.Status == ServiceControllerStatus.StartPending)
                    {
                        return;
                    }
                    sc.Start();
                }
            }, ct);
        }

        public Task StopAsync(string serviceName, CancellationToken ct)
        {
            return Task.Run(() =>
            {
                ct.ThrowIfCancellationRequested();
                using (var sc = new ServiceController(serviceName))
                {
                    sc.Refresh();
                    if (sc.Status == ServiceControllerStatus.Stopped || sc.Status == ServiceControllerStatus.StopPending)
                    {
                        return;
                    }
                    sc.Stop();
                }
            }, ct);
        }

        private static bool IsServiceNotFoundException(InvalidOperationException ex)
        {
            var win32 = ex.InnerException as Win32Exception;
            return win32 != null && (win32.NativeErrorCode == 1060 || win32.NativeErrorCode == 1072);
        }

        private static string FormatScmException(Exception ex)
        {
            var win32 = ex.InnerException as Win32Exception ?? ex as Win32Exception;
            if (win32 != null && win32.NativeErrorCode == 5)
            {
                return "Access denied querying or controlling service (code 5).";
            }
            return ex.Message;
        }
    }

    public sealed class HttpReadinessProbe : IHttpReadinessProbe
    {
        private static readonly HttpClient SharedClient = new HttpClient
        {
            Timeout = TimeSpan.FromMilliseconds(1500)
        };

        public async Task<bool> IsReadyAsync(string localUrl, CancellationToken ct)
        {
            if (string.IsNullOrWhiteSpace(localUrl)) return false;
            try
            {
                string probeUrl = localUrl.TrimEnd('/') + "/api/config";
                using (var resp = await SharedClient.GetAsync(probeUrl, ct).ConfigureAwait(false))
                {
                    return (int)resp.StatusCode == 200;
                }
            }
            catch
            {
                return false;
            }
        }
    }

    public sealed class NamedPipeTelemetryClient : IPipeTelemetryClient
    {
        private readonly WindowsNamedPipeClient _client;

        public NamedPipeTelemetryClient(string pipeName)
        {
            _client = new WindowsNamedPipeClient(pipeName);
        }

        public Task<PipeClientResult> GetStatusAsync(CancellationToken ct)
        {
            return _client.SendCommandAsync(PipeProtocol.CmdGetStatus, ct);
        }

        public Task<PipeClientResult> GetDiagnosticsSummaryAsync(CancellationToken ct)
        {
            return _client.SendCommandAsync(PipeProtocol.CmdGetDiagnosticsSummary, ct);
        }
    }

    public static class ServiceStateMapper
    {
        public static ScmServiceState FromServiceControllerStatus(ServiceControllerStatus status)
        {
            switch (status)
            {
                case ServiceControllerStatus.Stopped: return ScmServiceState.Stopped;
                case ServiceControllerStatus.StartPending: return ScmServiceState.StartPending;
                case ServiceControllerStatus.Running: return ScmServiceState.Running;
                case ServiceControllerStatus.StopPending: return ScmServiceState.StopPending;
                case ServiceControllerStatus.Paused: return ScmServiceState.Paused;
                case ServiceControllerStatus.PausePending: return ScmServiceState.PausePending;
                case ServiceControllerStatus.ContinuePending: return ScmServiceState.ContinuePending;
                default: return ScmServiceState.Unknown;
            }
        }

        public static ServiceMenuAvailability GetMenuAvailability(ScmServiceState state, bool operationInProgress)
        {
            if (operationInProgress)
            {
                return new ServiceMenuAvailability
                {
                    CanStart = false,
                    CanStop = false,
                    CanRestart = false,
                    IsPending = true
                };
            }

            switch (state)
            {
                case ScmServiceState.Running:
                    return new ServiceMenuAvailability
                    {
                        CanStart = false,
                        CanStop = true,
                        CanRestart = true,
                        IsPending = false
                    };
                case ScmServiceState.Stopped:
                    return new ServiceMenuAvailability
                    {
                        CanStart = true,
                        CanStop = false,
                        CanRestart = false,
                        IsPending = false
                    };
                case ScmServiceState.StartPending:
                case ScmServiceState.StopPending:
                case ScmServiceState.PausePending:
                case ScmServiceState.ContinuePending:
                    return new ServiceMenuAvailability
                    {
                        CanStart = false,
                        CanStop = false,
                        CanRestart = false,
                        IsPending = true
                    };
                default:
                    return new ServiceMenuAvailability
                    {
                        CanStart = false,
                        CanStop = false,
                        CanRestart = false,
                        IsPending = false
                    };
            }
        }

        public static string FormatScmStateLabel(ScmServiceState state)
        {
            switch (state)
            {
                case ScmServiceState.Running: return "Running";
                case ScmServiceState.Stopped: return "Stopped";
                case ScmServiceState.StartPending: return "Starting (START_PENDING)";
                case ScmServiceState.StopPending: return "Stopping (STOP_PENDING)";
                case ScmServiceState.Paused: return "Paused";
                case ScmServiceState.PausePending: return "Pausing";
                case ScmServiceState.ContinuePending: return "Resuming";
                case ScmServiceState.NotInstalled: return "Not Installed";
                case ScmServiceState.Error: return "Error";
                default: return "Unknown";
            }
        }
    }

    public sealed class ServiceLifecycleController
    {
        private readonly IServiceControlBackend _backend;
        private readonly TimeSpan _operationTimeout;
        private readonly TimeSpan _pollInterval;

        public ServiceLifecycleController(
            IServiceControlBackend backend,
            TimeSpan? operationTimeout = null,
            TimeSpan? pollInterval = null)
        {
            _backend = backend ?? throw new ArgumentNullException(nameof(backend));
            _operationTimeout = operationTimeout ?? TimeSpan.FromSeconds(25);
            _pollInterval = pollInterval ?? TimeSpan.FromMilliseconds(250);
        }

        public Task<ScmQueryResult> QueryAsync(string serviceName, CancellationToken ct)
        {
            return _backend.QueryStatusAsync(serviceName, ct);
        }

        public async Task<ServiceOperationResult> StartAndWaitAsync(string serviceName, CancellationToken ct)
        {
            ScmQueryResult current = await _backend.QueryStatusAsync(serviceName, ct).ConfigureAwait(false);
            if (current.State == ScmServiceState.NotInstalled || current.State == ScmServiceState.Error)
            {
                return new ServiceOperationResult
                {
                    Success = false,
                    FinalState = current.State,
                    Message = current.ErrorMessage
                };
            }
            if (current.State == ScmServiceState.Running)
            {
                return new ServiceOperationResult
                {
                    Success = true,
                    FinalState = ScmServiceState.Running,
                    Message = "Service is already running."
                };
            }
            if (current.State == ScmServiceState.StopPending)
            {
                ServiceOperationResult waitStop = await PollForStateAsync(serviceName, ScmServiceState.Stopped, ct).ConfigureAwait(false);
                if (!waitStop.Success) return waitStop;
            }

            if (current.State != ScmServiceState.StartPending)
            {
                try
                {
                    await _backend.StartAsync(serviceName, ct).ConfigureAwait(false);
                }
                catch (Exception ex)
                {
                    return new ServiceOperationResult
                    {
                        Success = false,
                        FinalState = current.State,
                        Message = "Failed to start service: " + ex.Message
                    };
                }
            }

            return await PollForStateAsync(serviceName, ScmServiceState.Running, ct).ConfigureAwait(false);
        }

        public async Task<ServiceOperationResult> StopAndWaitAsync(string serviceName, CancellationToken ct)
        {
            ScmQueryResult current = await _backend.QueryStatusAsync(serviceName, ct).ConfigureAwait(false);
            if (current.State == ScmServiceState.NotInstalled || current.State == ScmServiceState.Error)
            {
                return new ServiceOperationResult
                {
                    Success = false,
                    FinalState = current.State,
                    Message = current.ErrorMessage
                };
            }
            if (current.State == ScmServiceState.Stopped)
            {
                return new ServiceOperationResult
                {
                    Success = true,
                    FinalState = ScmServiceState.Stopped,
                    Message = "Service is already stopped."
                };
            }

            if (current.State != ScmServiceState.StopPending)
            {
                try
                {
                    await _backend.StopAsync(serviceName, ct).ConfigureAwait(false);
                }
                catch (Exception ex)
                {
                    return new ServiceOperationResult
                    {
                        Success = false,
                        FinalState = current.State,
                        Message = "Failed to stop service: " + ex.Message
                    };
                }
            }

            return await PollForStateAsync(serviceName, ScmServiceState.Stopped, ct).ConfigureAwait(false);
        }

        public async Task<ServiceOperationResult> RestartAndWaitAsync(string serviceName, CancellationToken ct)
        {
            ServiceOperationResult stopResult = await StopAndWaitAsync(serviceName, ct).ConfigureAwait(false);
            if (!stopResult.Success)
            {
                return new ServiceOperationResult
                {
                    Success = false,
                    FinalState = stopResult.FinalState,
                    Message = "Restart aborted during stop: " + stopResult.Message
                };
            }

            ServiceOperationResult startResult = await StartAndWaitAsync(serviceName, ct).ConfigureAwait(false);
            if (!startResult.Success)
            {
                return new ServiceOperationResult
                {
                    Success = false,
                    FinalState = startResult.FinalState,
                    Message = "Restart failed during start: " + startResult.Message
                };
            }

            return new ServiceOperationResult
            {
                Success = true,
                FinalState = ScmServiceState.Running,
                Message = "Service restarted cleanly."
            };
        }

        private async Task<ServiceOperationResult> PollForStateAsync(string serviceName, ScmServiceState targetState, CancellationToken ct)
        {
            var sw = Stopwatch.StartNew();
            ScmQueryResult last = await _backend.QueryStatusAsync(serviceName, ct).ConfigureAwait(false);
            while (sw.Elapsed < _operationTimeout)
            {
                if (last.State == targetState)
                {
                    return new ServiceOperationResult
                    {
                        Success = true,
                        FinalState = targetState,
                        Message = "Service reached state " + ServiceStateMapper.FormatScmStateLabel(targetState) + "."
                    };
                }
                if (last.State == ScmServiceState.Error || last.State == ScmServiceState.NotInstalled)
                {
                    return new ServiceOperationResult
                    {
                        Success = false,
                        FinalState = last.State,
                        Message = last.ErrorMessage
                    };
                }

                await Task.Delay(_pollInterval, ct).ConfigureAwait(false);
                last = await _backend.QueryStatusAsync(serviceName, ct).ConfigureAwait(false);
            }

            return new ServiceOperationResult
            {
                Success = false,
                FinalState = last.State,
                Message = "Timed out after " + (int)_operationTimeout.TotalSeconds +
                          "s waiting for service to reach " + ServiceStateMapper.FormatScmStateLabel(targetState) +
                          " (last SCM state: " + ServiceStateMapper.FormatScmStateLabel(last.State) + ")."
            };
        }
    }
}
