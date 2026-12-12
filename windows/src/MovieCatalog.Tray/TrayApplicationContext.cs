using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.NetworkInformation;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using MovieCatalog.Tray.Core;

namespace MovieCatalog.Tray
{
    internal sealed class TrayApplicationContext : ApplicationContext
    {
        private readonly TrayConfiguration _config;
        private readonly TrayCoordinator _coordinator;
        private readonly SingleInstanceGuard _instanceGuard;
        private readonly NotifyIcon _notifyIcon;
        private readonly ContextMenuStrip _menu;
        private readonly ToolStripMenuItem _openMenuItem;
        private readonly ToolStripMenuItem _statusMenuItem;
        private readonly ToolStripMenuItem _startMenuItem;
        private readonly ToolStripMenuItem _restartMenuItem;
        private readonly ToolStripMenuItem _stopMenuItem;
        private readonly ToolStripMenuItem _logsMenuItem;
        private readonly ToolStripMenuItem _exitMenuItem;
        private readonly System.Windows.Forms.Timer _pollTimer;
        private readonly SemaphoreSlim _refreshGate = new SemaphoreSlim(1, 1);

        private StatusForm _statusForm;
        private Icon _currentIcon;
        private TrayStatusSnapshot _lastSnapshot;
        private bool _disposed;

        public TrayApplicationContext(
            TrayConfiguration config,
            TrayCoordinator coordinator,
            SingleInstanceGuard instanceGuard)
        {
            _config = config ?? throw new ArgumentNullException(nameof(config));
            _coordinator = coordinator ?? throw new ArgumentNullException(nameof(coordinator));
            _instanceGuard = instanceGuard;

            _menu = new ContextMenuStrip();
            _openMenuItem = new ToolStripMenuItem("Open MovieCatalog", null, (s, e) => _ = OpenMovieCatalogAsync())
            {
                Font = new Font(Control.DefaultFont, FontStyle.Bold)
            };
            _statusMenuItem = new ToolStripMenuItem("Service status: Checking...", null, (s, e) => ShowStatusWindow());
            _startMenuItem = new ToolStripMenuItem("Start", null, (s, e) => _ = ExecuteLifecycleAsync("Starting service...", () => _coordinator.StartServiceAsync()))
            {
                Enabled = false
            };
            _restartMenuItem = new ToolStripMenuItem("Restart", null, (s, e) => _ = ExecuteLifecycleAsync("Restarting service...", () => _coordinator.RestartServiceAsync()))
            {
                Enabled = false
            };
            _stopMenuItem = new ToolStripMenuItem("Stop", null, (s, e) => _ = ExecuteLifecycleAsync("Stopping service...", () => _coordinator.StopServiceAsync()))
            {
                Enabled = false
            };
            _logsMenuItem = new ToolStripMenuItem("Open logs", null, (s, e) => OpenLogsDirectory());
            _exitMenuItem = new ToolStripMenuItem("Exit Tray", null, (s, e) => ExitTrayWithoutStoppingService());

            _menu.Items.AddRange(new ToolStripItem[]
            {
                _openMenuItem,
                _statusMenuItem,
                new ToolStripSeparator(),
                _startMenuItem,
                _restartMenuItem,
                _stopMenuItem,
                new ToolStripSeparator(),
                _logsMenuItem,
                _exitMenuItem
            });

            _currentIcon = TrayIconFactory.CreateStatusIcon(ScmServiceState.Unknown, false);
            _notifyIcon = new NotifyIcon
            {
                Icon = _currentIcon,
                Text = "MovieCatalog Service: Checking...",
                ContextMenuStrip = _menu,
                Visible = true
            };
            _notifyIcon.DoubleClick += (s, e) => ShowStatusWindow();

            NetworkChange.NetworkAddressChanged += OnNetworkChanged;
            NetworkChange.NetworkAvailabilityChanged += OnNetworkChanged;

            _pollTimer = new System.Windows.Forms.Timer { Interval = 3000 };
            _pollTimer.Tick += (s, e) => _ = RefreshStatusAsync();
            _pollTimer.Start();

            _ = RefreshStatusAsync();
        }

        private void OnNetworkChanged(object sender, EventArgs e)
        {
            if (_disposed) return;
            _ = RefreshStatusAsync();
        }

        private void ShowStatusWindow()
        {
            if (_statusForm == null || _statusForm.IsDisposed)
            {
                _statusForm = new StatusForm();
                _statusForm.StartRequested += (s, e) => _ = ExecuteLifecycleAsync("Starting service...", () => _coordinator.StartServiceAsync());
                _statusForm.StopRequested += (s, e) => _ = ExecuteLifecycleAsync("Stopping service...", () => _coordinator.StopServiceAsync());
                _statusForm.RestartRequested += (s, e) => _ = ExecuteLifecycleAsync("Restarting service...", () => _coordinator.RestartServiceAsync());
                _statusForm.OpenBrowserRequested += (s, e) => _ = OpenMovieCatalogAsync();
                _statusForm.OpenLogsRequested += (s, e) => OpenLogsDirectory();
                _statusForm.RefreshRequested += (s, e) => _ = RefreshStatusAsync();
            }

            if (_lastSnapshot != null)
            {
                LogReadResult logResult = LogReader.ReadBoundedExcerpt(_lastSnapshot.LogDir);
                _statusForm.ApplySnapshot(_lastSnapshot, logResult);
            }

            if (!_statusForm.Visible)
            {
                _statusForm.Show();
            }
            if (_statusForm.WindowState == FormWindowState.Minimized)
            {
                _statusForm.WindowState = FormWindowState.Normal;
            }
            _statusForm.Activate();
            _ = RefreshStatusAsync();
        }

        private async Task RefreshStatusAsync()
        {
            if (_disposed) return;
            if (!await _refreshGate.WaitAsync(0))
            {
                return;
            }

            try
            {
                TrayStatusSnapshot snap = await _coordinator.RefreshAsync();
                string logDir = string.IsNullOrWhiteSpace(snap.LogDir) ? _config.LogDir : snap.LogDir;
                LogReadResult logResult = await Task.Run(() => LogReader.ReadBoundedExcerpt(logDir));

                if (_disposed) return;
                _lastSnapshot = snap;
                ApplySnapshotToUi(snap, logResult);
            }
            catch (Exception ex)
            {
                if (!_disposed && _statusForm != null && !_statusForm.IsDisposed && _statusForm.Visible)
                {
                    _statusForm.SetFeedback("Status refresh failed: " + ex.Message, isError: true);
                }
            }
            finally
            {
                _refreshGate.Release();
            }
        }

        private void ApplySnapshotToUi(TrayStatusSnapshot snap, LogReadResult logResult)
        {
            _statusMenuItem.Text = "Service status: " + snap.StatusSummary;
            _startMenuItem.Enabled = snap.MenuAvailability.CanStart;
            _stopMenuItem.Enabled = snap.MenuAvailability.CanStop;
            _restartMenuItem.Enabled = snap.MenuAvailability.CanRestart;

            string tooltip = "MovieCatalog: " + snap.StatusSummary;
            if (tooltip.Length > 63) tooltip = tooltip.Substring(0, 63);
            _notifyIcon.Text = tooltip;

            Icon nextIcon = TrayIconFactory.CreateStatusIcon(snap.ScmState, snap.AppReady);
            Icon oldIcon = _currentIcon;
            _currentIcon = nextIcon;
            _notifyIcon.Icon = nextIcon;
            if (oldIcon != null) oldIcon.Dispose();

            if (_statusForm != null && !_statusForm.IsDisposed)
            {
                _statusForm.ApplySnapshot(snap, logResult);
            }
        }

        private async Task ExecuteLifecycleAsync(string pendingLabel, Func<Task<ServiceOperationResult>> action)
        {
            if (_coordinator.OperationInProgress) return;

            _statusMenuItem.Text = "Service status: " + pendingLabel;
            _startMenuItem.Enabled = false;
            _stopMenuItem.Enabled = false;
            _restartMenuItem.Enabled = false;
            if (_statusForm != null && !_statusForm.IsDisposed)
            {
                _statusForm.SetFeedback(pendingLabel, isError: false);
            }

            ServiceOperationResult result = await action();
            await RefreshStatusAsync();

            if (!result.Success)
            {
                if (_statusForm != null && !_statusForm.IsDisposed && _statusForm.Visible)
                {
                    _statusForm.SetFeedback(result.Message, isError: true);
                }
                MessageBox.Show(
                    result.Message,
                    "MovieCatalog Service",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning);
            }
        }

        private async Task OpenMovieCatalogAsync()
        {
            await RefreshStatusAsync();
            TrayStatusSnapshot snap = _lastSnapshot;
            string url = snap != null ? snap.LocalUrl : _config.LocalUrl;

            if (snap != null && snap.AppReady)
            {
                LaunchBrowser(url);
                return;
            }

            string stateText = snap != null
                ? ServiceStateMapper.FormatScmStateLabel(snap.ScmState)
                : "Unknown";
            DialogResult choice = MessageBox.Show(
                string.Format(
                    "MovieCatalog is not ready yet (Service state: {0}).\n\nURL: {1}\n\nClick Retry to refresh and check readiness again.",
                    stateText,
                    url),
                "MovieCatalog Not Ready",
                MessageBoxButtons.RetryCancel,
                MessageBoxIcon.Information);

            if (choice == DialogResult.Retry)
            {
                await RefreshStatusAsync();
                if (_lastSnapshot != null && _lastSnapshot.AppReady)
                {
                    LaunchBrowser(_lastSnapshot.LocalUrl);
                }
                else
                {
                    ShowStatusWindow();
                }
            }
        }

        private static void LaunchBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = url,
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Could not open default browser for " + url + ": " + ex.Message,
                    "MovieCatalog Tray",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }

        private void OpenLogsDirectory()
        {
            string logDir = _lastSnapshot != null && !string.IsNullOrWhiteSpace(_lastSnapshot.LogDir)
                ? _lastSnapshot.LogDir
                : _config.LogDir;

            if (!Directory.Exists(logDir))
            {
                MessageBox.Show(
                    "Log directory does not exist yet:\n" + logDir + "\n\nStart MovieCatalogService once to initialize service logs.",
                    "MovieCatalog Logs",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
                return;
            }

            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "explorer.exe",
                    Arguments = "\"" + logDir + "\"",
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Could not open log directory '" + logDir + "': " + ex.Message,
                    "MovieCatalog Logs",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }

        private void ExitTrayWithoutStoppingService()
        {
            // Exit Tray cleanly without stopping or restarting MovieCatalogService
            _coordinator.RequestTrayExit(() => ExitThread());
        }

        protected override void Dispose(bool disposing)
        {
            if (!_disposed && disposing)
            {
                _disposed = true;
                NetworkChange.NetworkAddressChanged -= OnNetworkChanged;
                NetworkChange.NetworkAvailabilityChanged -= OnNetworkChanged;
                _pollTimer.Stop();
                _pollTimer.Dispose();
                _notifyIcon.Visible = false;
                _notifyIcon.Dispose();
                if (_currentIcon != null)
                {
                    _currentIcon.Dispose();
                    _currentIcon = null;
                }
                _menu.Dispose();
                if (_statusForm != null && !_statusForm.IsDisposed)
                {
                    _statusForm.AllowCloseForExit = true;
                    _statusForm.Close();
                    _statusForm.Dispose();
                }
                _refreshGate.Dispose();
                _instanceGuard?.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
