using System;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Forms;
using MovieCatalog.PipeCore;
using MovieCatalog.Tray.Core;

namespace MovieCatalog.Tray
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            TrayConfiguration cfg = ConfigResolver.Resolve(AppContext.BaseDirectory);

            if (HasArg(args, "--verify-startup"))
            {
                return RunStartupVerification(cfg);
            }

            using (var guard = new SingleInstanceGuard())
            {
                if (!guard.TryAcquire())
                {
                    return 0;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                var coordinator = new TrayCoordinator(cfg);
                using (var ctx = new TrayApplicationContext(cfg, coordinator, guard))
                {
                    Application.Run(ctx);
                }
            }
            return 0;
        }

        private static bool HasArg(string[] args, string flag)
        {
            if (args == null) return false;
            foreach (string a in args)
            {
                if (string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        /// <summary>
        /// Non-interactive startup & single-instance verification mode used by
        /// automated Windows CI verification. Exits immediately after validating
        /// config resolution, single-instance lock, SCM query, and Pipe client probe.
        /// </summary>
        private static int RunStartupVerification(TrayConfiguration cfg)
        {
            string testMutex = SingleInstanceGuard.DefaultMutexName + "_Verify_" + Guid.NewGuid().ToString("N");
            using (var guard1 = new SingleInstanceGuard())
            using (var guard2 = new SingleInstanceGuard())
            {
                if (!guard1.TryAcquire(testMutex) || guard2.TryAcquire(testMutex))
                {
                    Console.Error.WriteLine("SingleInstanceGuard verification failed.");
                    return 1;
                }

                var coordinator = new TrayCoordinator(cfg);
                TrayStatusSnapshot snap = coordinator.RefreshAsync(CancellationToken.None).GetAwaiter().GetResult();

                var payload = new Dictionary<string, object>(StringComparer.Ordinal)
                {
                    { "verifyStartupOk", true },
                    { "singleInstanceOk", true },
                    { "serviceName", snap.ServiceName },
                    { "scmState", snap.ScmState.ToString() },
                    { "appReady", snap.AppReady },
                    { "pipeAvailable", snap.PipeAvailable },
                    { "port", snap.Port },
                    { "localUrl", snap.LocalUrl },
                    { "logDir", snap.LogDir },
                    { "lastError", snap.LastError ?? string.Empty },
                    { "lanUrlCount", snap.LanUrls != null ? snap.LanUrls.Count : 0 }
                };
                Console.WriteLine(PipeJson.Serialize(payload));
            }
            return 0;
        }
    }
}
