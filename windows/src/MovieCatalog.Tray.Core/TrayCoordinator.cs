using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using MovieCatalog.PipeCore;

namespace MovieCatalog.Tray.Core
{
    /// <summary>
    /// Coordinates SCM state, Named Pipe runtime telemetry, HTTP readiness probe,
    /// LAN URL discovery, and non-destructive Exit semantics.
    /// Never hosts or launches node.exe and never stops the service when exiting the Tray.
    /// </summary>
    public sealed class TrayCoordinator
    {
        private readonly TrayConfiguration _config;
        private readonly ServiceLifecycleController _lifecycle;
        private readonly IPipeTelemetryClient _pipeClient;
        private readonly IHttpReadinessProbe _httpProbe;
        private readonly Func<int, IReadOnlyList<LanEndpoint>> _lanDiscoverer;
        private volatile bool _operationInProgress;

        public TrayCoordinator(
            TrayConfiguration config,
            IServiceControlBackend scmBackend = null,
            IPipeTelemetryClient pipeClient = null,
            IHttpReadinessProbe httpProbe = null,
            Func<int, IReadOnlyList<LanEndpoint>> lanDiscoverer = null,
            TimeSpan? operationTimeout = null,
            TimeSpan? pollInterval = null)
        {
            _config = config ?? throw new ArgumentNullException(nameof(config));
            _lifecycle = new ServiceLifecycleController(
                scmBackend ?? new WindowsServiceBackend(),
                operationTimeout,
                pollInterval);
            _pipeClient = pipeClient ?? new NamedPipeTelemetryClient(_config.PipeName);
            _httpProbe = httpProbe ?? new HttpReadinessProbe();
            _lanDiscoverer = lanDiscoverer ?? LanUrlDiscovery.DiscoverFromSystem;
        }

        public bool OperationInProgress { get { return _operationInProgress; } }

        public async Task<TrayStatusSnapshot> RefreshAsync(CancellationToken ct = default(CancellationToken))
        {
            ScmQueryResult scm = await _lifecycle.QueryAsync(_config.ServiceName, ct).ConfigureAwait(false);
            int effectivePort = _config.Port;
            bool pipeAvailable = false;
            bool appReady = false;
            bool reconciling = false;
            string version = string.Empty;
            long moviesCount = 0;
            long gamesCount = 0;
            long ordersCount = 0;
            long wsClients = 0;
            string logDir = _config.LogDir;
            string lastError = scm.ErrorMessage ?? string.Empty;

            if (scm.State == ScmServiceState.Running)
            {
                PipeClientResult pipeRes = await _pipeClient.GetStatusAsync(ct).ConfigureAwait(false);
                if (pipeRes.PipeAvailable && pipeRes.Ok && pipeRes.Data != null)
                {
                    pipeAvailable = true;
                    appReady = ReadBool(pipeRes.Data, "serviceReady");
                    reconciling = ReadBool(pipeRes.Data, "reconciling");
                    version = ReadString(pipeRes.Data, "version");
                    long pipePort = ReadLong(pipeRes.Data, "port");
                    if (pipePort >= 1 && pipePort <= 65535) effectivePort = (int)pipePort;
                    moviesCount = ReadLong(pipeRes.Data, "moviesCount");
                    gamesCount = ReadLong(pipeRes.Data, "gamesCount");
                    ordersCount = ReadLong(pipeRes.Data, "ordersCount");
                    wsClients = ReadLong(pipeRes.Data, "wsClients");

                    string pipeLogDir = ReadString(pipeRes.Data, "logDir");
                    if (!string.IsNullOrWhiteSpace(pipeLogDir)) logDir = pipeLogDir;

                    string pipeErr = ReadString(pipeRes.Data, "lastError");
                    if (!string.IsNullOrWhiteSpace(pipeErr)) lastError = pipeErr;
                }
                else
                {
                    // Fallback HTTP readiness check even if pipe hasn't warmed up yet
                    appReady = await _httpProbe.IsReadyAsync("http://localhost:" + effectivePort + "/", ct).ConfigureAwait(false);
                    if (!pipeRes.PipeAvailable)
                    {
                        if (string.IsNullOrWhiteSpace(lastError))
                        {
                            lastError = "Runtime telemetry pipe is not responding yet.";
                        }
                    }
                    else if (!pipeRes.Ok && !string.IsNullOrWhiteSpace(pipeRes.Error))
                    {
                        lastError = pipeRes.Error;
                    }
                }
            }

            IReadOnlyList<LanEndpoint> lanUrls = _lanDiscoverer(effectivePort);
            string localUrl = "http://localhost:" + effectivePort + "/";

            string readinessText;
            if (scm.State == ScmServiceState.Running)
            {
                if (appReady && reconciling) readinessText = "Ready (reconciling library)";
                else if (appReady) readinessText = "Ready (HTTP & WebSocket listening)";
                else readinessText = "Starting / Not ready yet";
            }
            else if (scm.State == ScmServiceState.StartPending)
            {
                readinessText = "Service starting...";
            }
            else if (scm.State == ScmServiceState.StopPending)
            {
                readinessText = "Service stopping...";
            }
            else
            {
                readinessText = "Unavailable (service is " + ServiceStateMapper.FormatScmStateLabel(scm.State) + ")";
            }

            string summary = scm.State == ScmServiceState.Running
                ? (appReady ? "Running — Ready" : "Running — Starting up")
                : ServiceStateMapper.FormatScmStateLabel(scm.State);

            return new TrayStatusSnapshot
            {
                ServiceName = _config.ServiceName,
                ScmState = scm.State,
                AppReady = appReady,
                Reconciling = reconciling,
                PipeAvailable = pipeAvailable,
                StatusSummary = summary,
                ReadinessSummary = readinessText,
                LocalUrl = localUrl,
                Port = effectivePort,
                Version = version,
                MoviesCount = moviesCount,
                GamesCount = gamesCount,
                OrdersCount = ordersCount,
                WsClients = wsClients,
                LogDir = logDir,
                LastError = lastError,
                LanUrls = lanUrls,
                MenuAvailability = ServiceStateMapper.GetMenuAvailability(scm.State, _operationInProgress),
                RefreshedAtLocal = DateTime.Now
            };
        }

        public async Task<ServiceOperationResult> StartServiceAsync(CancellationToken ct = default(CancellationToken))
        {
            _operationInProgress = true;
            try
            {
                return await _lifecycle.StartAndWaitAsync(_config.ServiceName, ct).ConfigureAwait(false);
            }
            finally
            {
                _operationInProgress = false;
            }
        }

        public async Task<ServiceOperationResult> StopServiceAsync(CancellationToken ct = default(CancellationToken))
        {
            _operationInProgress = true;
            try
            {
                return await _lifecycle.StopAndWaitAsync(_config.ServiceName, ct).ConfigureAwait(false);
            }
            finally
            {
                _operationInProgress = false;
            }
        }

        public async Task<ServiceOperationResult> RestartServiceAsync(CancellationToken ct = default(CancellationToken))
        {
            _operationInProgress = true;
            try
            {
                return await _lifecycle.RestartAndWaitAsync(_config.ServiceName, ct).ConfigureAwait(false);
            }
            finally
            {
                _operationInProgress = false;
            }
        }

        public async Task<PipeClientResult> GetDiagnosticsAsync(CancellationToken ct = default(CancellationToken))
        {
            return await _pipeClient.GetDiagnosticsSummaryAsync(ct).ConfigureAwait(false);
        }

        public void RequestTrayExit(Action exitAction)
        {
            // Exiting the Tray companion NEVER calls StopServiceAsync or modifies the Windows Service.
            if (exitAction != null) exitAction();
        }

        private static bool ReadBool(Dictionary<string, object> dict, string key)
        {
            object val;
            return dict.TryGetValue(key, out val) && val is bool && (bool)val;
        }

        private static long ReadLong(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return 0;
            if (val is long) return (long)val;
            if (val is int) return (int)val;
            return 0;
        }

        private static string ReadString(Dictionary<string, object> dict, string key)
        {
            object val;
            return dict.TryGetValue(key, out val) ? (val as string ?? string.Empty) : string.Empty;
        }
    }
}
