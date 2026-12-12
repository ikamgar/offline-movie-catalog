using System;
using System.Collections.Generic;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;
using MovieCatalog.PipeCore;
using MovieCatalog.Tray.Core;
using Xunit;

namespace MovieCatalog.Tests
{
    public sealed class ServiceStateTests
    {
        private sealed class FakeScmBackend : IServiceControlBackend
        {
            public readonly List<string> Calls = new List<string>();
            public ScmServiceState CurrentState = ScmServiceState.Stopped;
            public string ErrorMessage = string.Empty;
            public Func<ScmServiceState> OnStartTransition;
            public Func<ScmServiceState> OnStopTransition;

            public Task<ScmQueryResult> QueryStatusAsync(string serviceName, CancellationToken ct)
            {
                Calls.Add("query:" + serviceName);
                return Task.FromResult(new ScmQueryResult
                {
                    State = CurrentState,
                    ErrorMessage = ErrorMessage
                });
            }

            public Task StartAsync(string serviceName, CancellationToken ct)
            {
                Calls.Add("start:" + serviceName);
                if (OnStartTransition != null) CurrentState = OnStartTransition();
                else CurrentState = ScmServiceState.Running;
                return Task.CompletedTask;
            }

            public Task StopAsync(string serviceName, CancellationToken ct)
            {
                Calls.Add("stop:" + serviceName);
                if (OnStopTransition != null) CurrentState = OnStopTransition();
                else CurrentState = ScmServiceState.Stopped;
                return Task.CompletedTask;
            }
        }

        private sealed class FakePipeClient : IPipeTelemetryClient
        {
            public PipeClientResult NextResult = new PipeClientResult { PipeAvailable = false, Ok = false, Code = "PIPE_UNAVAILABLE" };

            public Task<PipeClientResult> GetStatusAsync(CancellationToken ct)
            {
                return Task.FromResult(NextResult);
            }

            public Task<PipeClientResult> GetDiagnosticsSummaryAsync(CancellationToken ct)
            {
                return Task.FromResult(NextResult);
            }
        }

        private sealed class FakeHttpProbe : IHttpReadinessProbe
        {
            public bool Ready;
            public Task<bool> IsReadyAsync(string localUrl, CancellationToken ct)
            {
                return Task.FromResult(Ready);
            }
        }

        [Fact]
        public void ServiceStateMapper_MapsStatusesAndMenuEnablementCorrectly()
        {
            Assert.Equal(ScmServiceState.Running, ServiceStateMapper.FromServiceControllerStatus(ServiceControllerStatus.Running));
            Assert.Equal(ScmServiceState.Stopped, ServiceStateMapper.FromServiceControllerStatus(ServiceControllerStatus.Stopped));
            Assert.Equal(ScmServiceState.StartPending, ServiceStateMapper.FromServiceControllerStatus(ServiceControllerStatus.StartPending));
            Assert.Equal(ScmServiceState.StopPending, ServiceStateMapper.FromServiceControllerStatus(ServiceControllerStatus.StopPending));

            var running = ServiceStateMapper.GetMenuAvailability(ScmServiceState.Running, false);
            Assert.False(running.CanStart);
            Assert.True(running.CanStop);
            Assert.True(running.CanRestart);
            Assert.False(running.IsPending);

            var stopped = ServiceStateMapper.GetMenuAvailability(ScmServiceState.Stopped, false);
            Assert.True(stopped.CanStart);
            Assert.False(stopped.CanStop);
            Assert.False(stopped.CanRestart);
            Assert.False(stopped.IsPending);

            var pending = ServiceStateMapper.GetMenuAvailability(ScmServiceState.StartPending, false);
            Assert.False(pending.CanStart);
            Assert.False(pending.CanStop);
            Assert.False(pending.CanRestart);
            Assert.True(pending.IsPending);

            var busy = ServiceStateMapper.GetMenuAvailability(ScmServiceState.Running, true);
            Assert.False(busy.CanStart);
            Assert.False(busy.CanStop);
            Assert.False(busy.CanRestart);
            Assert.True(busy.IsPending);
        }

        [Fact]
        public async Task ServiceLifecycleController_HandlesPendingAndTimeoutBounds()
        {
            var backend = new FakeScmBackend
            {
                CurrentState = ScmServiceState.Stopped,
                OnStartTransition = () => ScmServiceState.StartPending
            };

            var controller = new ServiceLifecycleController(
                backend,
                operationTimeout: TimeSpan.FromMilliseconds(180),
                pollInterval: TimeSpan.FromMilliseconds(30));

            ServiceOperationResult res = await controller.StartAndWaitAsync("MovieCatalogService", CancellationToken.None);
            Assert.False(res.Success);
            Assert.Equal(ScmServiceState.StartPending, res.FinalState);
            Assert.Contains("Timed out", res.Message);
        }

        [Fact]
        public async Task ServiceLifecycleController_RestartPerformsControlledStopThenStart()
        {
            var backend = new FakeScmBackend { CurrentState = ScmServiceState.Running };
            int pollCount = 0;
            backend.OnStopTransition = () => ScmServiceState.StopPending;
            backend.OnStartTransition = () => ScmServiceState.StartPending;

            var steppingBackend = new TransitioningBackend(backend, () =>
            {
                pollCount++;
                if (backend.CurrentState == ScmServiceState.StopPending && pollCount >= 2)
                {
                    backend.CurrentState = ScmServiceState.Stopped;
                }
                else if (backend.CurrentState == ScmServiceState.StartPending && pollCount >= 4)
                {
                    backend.CurrentState = ScmServiceState.Running;
                }
            });

            var controller = new ServiceLifecycleController(
                steppingBackend,
                operationTimeout: TimeSpan.FromSeconds(2),
                pollInterval: TimeSpan.FromMilliseconds(15));

            ServiceOperationResult res = await controller.RestartAndWaitAsync("MovieCatalogService", CancellationToken.None);
            Assert.True(res.Success);
            Assert.Equal(ScmServiceState.Running, res.FinalState);

            int stopIdx = backend.Calls.IndexOf("stop:MovieCatalogService");
            int startIdx = backend.Calls.IndexOf("start:MovieCatalogService");
            Assert.True(stopIdx >= 0 && startIdx > stopIdx, "Restart must execute stop before start.");
        }

        [Fact]
        public async Task TrayCoordinator_DistinguishesRunningScmFromAppReadiness_AndExitNeverStopsService()
        {
            var cfg = new TrayConfiguration
            {
                ServiceName = "MovieCatalogService",
                PipeName = "MovieCatalogServicePipe",
                Port = 3000,
                LogDir = @"C:\ProgramData\MovieCatalog\logs"
            };
            var backend = new FakeScmBackend { CurrentState = ScmServiceState.Running };
            var pipe = new FakePipeClient();
            var http = new FakeHttpProbe { Ready = false };
            var coordinator = new TrayCoordinator(cfg, backend, pipe, http, _ => Array.Empty<LanEndpoint>());

            // SCM Running but neither Pipe nor HTTP is ready yet
            TrayStatusSnapshot startingSnap = await coordinator.RefreshAsync();
            Assert.Equal(ScmServiceState.Running, startingSnap.ScmState);
            Assert.False(startingSnap.AppReady);
            Assert.Contains("Starting", startingSnap.ReadinessSummary);

            // Pipe reports ready and port 4567
            pipe.NextResult = new PipeClientResult
            {
                PipeAvailable = true,
                Ok = true,
                Data = new Dictionary<string, object>
                {
                    { "serviceReady", true },
                    { "reconciling", false },
                    { "version", "6.0.1" },
                    { "port", 4567L },
                    { "moviesCount", 42L },
                    { "gamesCount", 3L },
                    { "ordersCount", 1L },
                    { "wsClients", 2L }
                }
            };
            TrayStatusSnapshot readySnap = await coordinator.RefreshAsync();
            Assert.True(readySnap.AppReady);
            Assert.Equal(4567, readySnap.Port);
            Assert.Equal("http://localhost:4567/", readySnap.LocalUrl);
            Assert.Equal(42, readySnap.MoviesCount);

            // Exit Tray must never invoke stop on SCM
            bool exited = false;
            coordinator.RequestTrayExit(() => { exited = true; });
            Assert.True(exited);
            Assert.DoesNotContain("stop:MovieCatalogService", backend.Calls);
        }

        private sealed class TransitioningBackend : IServiceControlBackend
        {
            private readonly FakeScmBackend _inner;
            private readonly Action _onQuery;

            public TransitioningBackend(FakeScmBackend inner, Action onQuery)
            {
                _inner = inner;
                _onQuery = onQuery;
            }

            public Task<ScmQueryResult> QueryStatusAsync(string serviceName, CancellationToken ct)
            {
                _onQuery();
                return _inner.QueryStatusAsync(serviceName, ct);
            }

            public Task StartAsync(string serviceName, CancellationToken ct) => _inner.StartAsync(serviceName, ct);
            public Task StopAsync(string serviceName, CancellationToken ct) => _inner.StopAsync(serviceName, ct);
        }
    }
}
