using System;
using System.Drawing;
using System.Windows.Forms;
using MovieCatalog.Tray.Core;

namespace MovieCatalog.Tray
{
    internal sealed class StatusForm : Form
    {
        private readonly Label _serviceNameValue;
        private readonly Label _scmStateValue;
        private readonly Label _readinessValue;
        private readonly Label _runtimeStatsValue;
        private readonly LinkLabel _localUrlLink;
        private readonly ListBox _lanUrlsList;
        private readonly Label _lanDisclaimerLabel;
        private readonly Label _logDirValue;
        private readonly TextBox _logPreviewBox;
        private readonly Label _feedbackLabel;
        private readonly Button _openBrowserBtn;
        private readonly Button _startBtn;
        private readonly Button _restartBtn;
        private readonly Button _stopBtn;
        private readonly Button _openLogsBtn;
        private readonly Button _refreshBtn;

        private string _currentLocalUrl = "http://localhost:3000/";

        public bool AllowCloseForExit { get; set; }

        public event EventHandler StartRequested;
        public event EventHandler StopRequested;
        public event EventHandler RestartRequested;
        public event EventHandler OpenBrowserRequested;
        public event EventHandler OpenLogsRequested;
        public event EventHandler RefreshRequested;

        public StatusForm()
        {
            Text = "MovieCatalog Service Status";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(640, 560);
            MinimumSize = new Size(560, 480);
            Font = new Font("Segoe UI", 9.5f);

            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(12),
                ColumnCount = 1,
                RowCount = 5
            };
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 36f));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 64f));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            // Status summary grid
            var infoGrid = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                ColumnCount = 2
            };
            infoGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 145));
            infoGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));

            _serviceNameValue = AddInfoRow(infoGrid, 0, "Windows Service:");
            _scmStateValue = AddInfoRow(infoGrid, 1, "SCM State:");
            _readinessValue = AddInfoRow(infoGrid, 2, "Application Readiness:");
            _runtimeStatsValue = AddInfoRow(infoGrid, 3, "Catalog Telemetry:");

            infoGrid.Controls.Add(new Label
            {
                Text = "Local URL:",
                AutoSize = true,
                Font = new Font(Font, FontStyle.Bold),
                Margin = new Padding(0, 4, 8, 4)
            }, 0, 4);
            _localUrlLink = new LinkLabel
            {
                Text = _currentLocalUrl,
                AutoSize = true,
                Margin = new Padding(0, 4, 0, 4)
            };
            _localUrlLink.LinkClicked += (s, e) => OpenBrowserRequested?.Invoke(this, EventArgs.Empty);
            infoGrid.Controls.Add(_localUrlLink, 1, 4);

            _logDirValue = AddInfoRow(infoGrid, 5, "Log Directory:");

            // Controls bar
            var buttonFlow = new FlowLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                Margin = new Padding(0, 8, 0, 8)
            };

            _openBrowserBtn = new Button { Text = "Open MovieCatalog", AutoSize = true, Padding = new Padding(6, 3, 6, 3) };
            _startBtn = new Button { Text = "Start", AutoSize = true, Padding = new Padding(6, 3, 6, 3) };
            _restartBtn = new Button { Text = "Restart", AutoSize = true, Padding = new Padding(6, 3, 6, 3) };
            _stopBtn = new Button { Text = "Stop", AutoSize = true, Padding = new Padding(6, 3, 6, 3) };
            _openLogsBtn = new Button { Text = "Open Logs", AutoSize = true, Padding = new Padding(6, 3, 6, 3) };
            _refreshBtn = new Button { Text = "Refresh", AutoSize = true, Padding = new Padding(6, 3, 6, 3) };

            _openBrowserBtn.Click += (s, e) => OpenBrowserRequested?.Invoke(this, EventArgs.Empty);
            _startBtn.Click += (s, e) => StartRequested?.Invoke(this, EventArgs.Empty);
            _restartBtn.Click += (s, e) => RestartRequested?.Invoke(this, EventArgs.Empty);
            _stopBtn.Click += (s, e) => StopRequested?.Invoke(this, EventArgs.Empty);
            _openLogsBtn.Click += (s, e) => OpenLogsRequested?.Invoke(this, EventArgs.Empty);
            _refreshBtn.Click += (s, e) => RefreshRequested?.Invoke(this, EventArgs.Empty);

            buttonFlow.Controls.AddRange(new Control[]
            {
                _openBrowserBtn, _startBtn, _restartBtn, _stopBtn, _openLogsBtn, _refreshBtn
            });

            // LAN URLs group
            var lanGroup = new GroupBox
            {
                Text = "LAN URLs (Active Local Interfaces)",
                Dock = DockStyle.Fill,
                Padding = new Padding(8)
            };
            var lanLayout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 2
            };
            lanLayout.RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
            lanLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            _lanUrlsList = new ListBox { Dock = DockStyle.Fill, HorizontalScrollbar = true };
            _lanDisclaimerLabel = new Label
            {
                Text = LanUrlDiscovery.ReachabilityNote,
                AutoSize = true,
                ForeColor = SystemColors.GrayText,
                MaximumSize = new Size(580, 0),
                Margin = new Padding(0, 4, 0, 0)
            };
            lanLayout.Controls.Add(_lanUrlsList, 0, 0);
            lanLayout.Controls.Add(_lanDisclaimerLabel, 0, 1);
            lanGroup.Controls.Add(lanLayout);

            // Log excerpt & diagnostics group
            var logsGroup = new GroupBox
            {
                Text = "Recent Service Log Excerpt (Bounded & Sanitized)",
                Dock = DockStyle.Fill,
                Padding = new Padding(8)
            };
            _logPreviewBox = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Both,
                WordWrap = false,
                Font = new Font("Consolas", 8.5f),
                BackColor = SystemColors.Window
            };
            logsGroup.Controls.Add(_logPreviewBox);

            // Feedback / diagnostic status bar
            _feedbackLabel = new Label
            {
                Dock = DockStyle.Bottom,
                AutoSize = true,
                MaximumSize = new Size(590, 0),
                Padding = new Padding(2, 6, 2, 2),
                Text = "Ready."
            };

            root.Controls.Add(infoGrid, 0, 0);
            root.Controls.Add(buttonFlow, 0, 1);
            root.Controls.Add(lanGroup, 0, 2);
            root.Controls.Add(logsGroup, 0, 3);
            root.Controls.Add(_feedbackLabel, 0, 4);

            Controls.Add(root);
        }

        private Label AddInfoRow(TableLayoutPanel grid, int row, string caption)
        {
            grid.Controls.Add(new Label
            {
                Text = caption,
                AutoSize = true,
                Font = new Font(Font, FontStyle.Bold),
                Margin = new Padding(0, 4, 8, 4)
            }, 0, row);

            var val = new Label
            {
                Text = "-",
                AutoSize = true,
                Margin = new Padding(0, 4, 0, 4)
            };
            grid.Controls.Add(val, 1, row);
            return val;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!AllowCloseForExit && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                return;
            }
            base.OnFormClosing(e);
        }

        public void SetFeedback(string message, bool isError = false)
        {
            _feedbackLabel.Text = message ?? string.Empty;
            _feedbackLabel.ForeColor = isError ? Color.DarkRed : SystemColors.ControlText;
        }

        public void ApplySnapshot(TrayStatusSnapshot snap, LogReadResult logResult)
        {
            if (snap == null) return;

            _serviceNameValue.Text = snap.ServiceName;
            _scmStateValue.Text = ServiceStateMapper.FormatScmStateLabel(snap.ScmState);
            _readinessValue.Text = snap.ReadinessSummary;
            _runtimeStatsValue.Text = snap.PipeAvailable
                ? string.Format(
                    "v{0} | Movies: {1} | Games: {2} | Orders: {3} | WS Clients: {4}",
                    string.IsNullOrEmpty(snap.Version) ? "?" : snap.Version,
                    snap.MoviesCount,
                    snap.GamesCount,
                    snap.OrdersCount,
                    snap.WsClients)
                : (snap.ScmState == ScmServiceState.Running
                    ? "Named Pipe telemetry unavailable (using SCM + HTTP probe)."
                    : "Service is not running.");

            _currentLocalUrl = snap.LocalUrl;
            _localUrlLink.Text = snap.LocalUrl;
            _logDirValue.Text = snap.LogDir ?? string.Empty;

            _startBtn.Enabled = snap.MenuAvailability.CanStart;
            _stopBtn.Enabled = snap.MenuAvailability.CanStop;
            _restartBtn.Enabled = snap.MenuAvailability.CanRestart;

            _lanUrlsList.BeginUpdate();
            _lanUrlsList.Items.Clear();
            if (snap.LanUrls == null || snap.LanUrls.Count == 0)
            {
                _lanUrlsList.Items.Add("No active LAN IPv4 addresses detected.");
            }
            else
            {
                foreach (LanEndpoint ep in snap.LanUrls)
                {
                    _lanUrlsList.Items.Add(ep.Url + "  (" + ep.InterfaceName + ")");
                }
            }
            _lanUrlsList.EndUpdate();

            if (logResult != null)
            {
                if (logResult.Lines != null && logResult.Lines.Count > 0)
                {
                    _logPreviewBox.Text = string.Join(Environment.NewLine, logResult.Lines);
                    _logPreviewBox.SelectionStart = _logPreviewBox.TextLength;
                    _logPreviewBox.ScrollToCaret();
                }
                else
                {
                    _logPreviewBox.Text = string.IsNullOrWhiteSpace(logResult.ErrorMessage)
                        ? "No log lines available."
                        : logResult.ErrorMessage;
                }
            }

            if (!string.IsNullOrWhiteSpace(snap.LastError))
            {
                SetFeedback("Last diagnostic: " + snap.LastError, isError: true);
            }
            else if (!snap.MenuAvailability.IsPending)
            {
                SetFeedback(
                    string.Format("Updated at {0:HH:mm:ss} — {1}", snap.RefreshedAtLocal, snap.StatusSummary),
                    isError: false);
            }
        }
    }
}
