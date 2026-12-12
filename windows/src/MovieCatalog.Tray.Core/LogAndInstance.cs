using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace MovieCatalog.Tray.Core
{
    public sealed class LogReadResult
    {
        public bool DirectoryExists { get; set; }
        public bool Accessible { get; set; }
        public string SelectedFile { get; set; }
        public IReadOnlyList<string> Lines { get; set; }
        public string ErrorMessage { get; set; }

        public LogReadResult()
        {
            Lines = Array.Empty<string>();
        }
    }

    public static class LogReader
    {
        private static readonly Regex AppLogPattern = new Regex(@"^app-\d{8}\.log$", RegexOptions.Compiled);
        private static readonly Regex WrapperLogPattern = new Regex(@"^MovieCatalogService.*\.(log)$", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        private static readonly Regex BearerRedact = new Regex(@"Bearer\s+[A-Za-z0-9._-]+", RegexOptions.Compiled | RegexOptions.IgnoreCase);
        private static readonly Regex SecretKeyRedact = new Regex(@"(password|token|secret)\s*[:=]\s*\S+", RegexOptions.Compiled | RegexOptions.IgnoreCase);

        public static LogReadResult ReadBoundedExcerpt(string logDir, int maxLines = 40, int maxBytes = 8192)
        {
            if (string.IsNullOrWhiteSpace(logDir) || !Directory.Exists(logDir))
            {
                return new LogReadResult
                {
                    DirectoryExists = false,
                    Accessible = false,
                    ErrorMessage = "Log directory does not exist yet: " + (logDir ?? "<unset>")
                };
            }

            try
            {
                string fullDir = Path.GetFullPath(logDir);
                var candidates = new DirectoryInfo(fullDir)
                    .GetFiles("*.log", SearchOption.TopDirectoryOnly)
                    .Where(f => AppLogPattern.IsMatch(f.Name) || WrapperLogPattern.IsMatch(f.Name))
                    .OrderByDescending(f => AppLogPattern.IsMatch(f.Name) ? 1 : 0)
                    .ThenByDescending(f => f.LastWriteTimeUtc)
                    .ToList();

                if (candidates.Count == 0)
                {
                    return new LogReadResult
                    {
                        DirectoryExists = true,
                        Accessible = true,
                        ErrorMessage = "No MovieCatalog log files have been written yet."
                    };
                }

                FileInfo chosen = candidates[0];
                string fullChosen = Path.GetFullPath(chosen.FullName);
                if (!fullChosen.StartsWith(fullDir.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                {
                    return new LogReadResult
                    {
                        DirectoryExists = true,
                        Accessible = false,
                        ErrorMessage = "Rejected unexpected log path outside log directory."
                    };
                }

                var lines = ReadTailLines(fullChosen, Math.Max(1, Math.Min(100, maxLines)), Math.Max(512, Math.Min(32768, maxBytes)));
                return new LogReadResult
                {
                    DirectoryExists = true,
                    Accessible = true,
                    SelectedFile = fullChosen,
                    Lines = lines,
                    ErrorMessage = string.Empty
                };
            }
            catch (Exception ex)
            {
                return new LogReadResult
                {
                    DirectoryExists = true,
                    Accessible = false,
                    ErrorMessage = "Cannot read logs: " + ex.Message
                };
            }
        }

        private static List<string> ReadTailLines(string filePath, int maxLines, int maxBytes)
        {
            using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                long len = fs.Length;
                if (len == 0) return new List<string>();
                int toRead = (int)Math.Min(len, maxBytes);
                fs.Seek(len - toRead, SeekOrigin.Begin);
                byte[] buf = new byte[toRead];
                int offset = 0;
                while (offset < toRead)
                {
                    int r = fs.Read(buf, offset, toRead - offset);
                    if (r == 0) break;
                    offset += r;
                }
                string text = Encoding.UTF8.GetString(buf, 0, offset);
                string[] split = text.Split(new[] { "\r\n", "\n", "\r" }, StringSplitOptions.RemoveEmptyEntries);
                var result = new List<string>();
                int start = Math.Max(0, split.Length - maxLines);
                for (int i = start; i < split.Length; i++)
                {
                    result.Add(SanitizeLine(split[i]));
                }
                return result;
            }
        }

        public static string SanitizeLine(string line)
        {
            if (string.IsNullOrEmpty(line)) return string.Empty;
            string s = BearerRedact.Replace(line, "Bearer [redacted]");
            s = SecretKeyRedact.Replace(s, "$1=[redacted]");
            return s.Length > 300 ? s.Substring(0, 300) : s;
        }
    }

    public sealed class SingleInstanceGuard : IDisposable
    {
        public const string DefaultMutexName = @"Local\MovieCatalogTraySingleInstance";

        private Mutex _mutex;
        private bool _ownsMutex;

        public bool IsPrimaryInstance { get { return _ownsMutex; } }

        public bool TryAcquire(string mutexName = DefaultMutexName)
        {
            if (_mutex != null) return _ownsMutex;
            bool createdNew;
            var candidate = new Mutex(true, string.IsNullOrWhiteSpace(mutexName) ? DefaultMutexName : mutexName, out createdNew);
            if (!createdNew)
            {
                candidate.Dispose();
                _ownsMutex = false;
                return false;
            }
            _mutex = candidate;
            _ownsMutex = true;
            return true;
        }

        public void Dispose()
        {
            if (_mutex != null)
            {
                try
                {
                    if (_ownsMutex)
                    {
                        _mutex.ReleaseMutex();
                    }
                }
                catch
                {
                    // Guard against mismatched thread release during shutdown
                }
                finally
                {
                    _mutex.Dispose();
                    _mutex = null;
                    _ownsMutex = false;
                }
            }
        }
    }
}
