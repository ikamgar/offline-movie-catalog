using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Xml.Linq;
using MovieCatalog.PipeCore;

namespace MovieCatalog.Tray.Core
{
    public sealed class TrayConfiguration
    {
        public string ServiceName { get; set; }
        public string PipeName { get; set; }
        public int Port { get; set; }
        public string ProgramDataRoot { get; set; }
        public string ConfigPath { get; set; }
        public string LogDir { get; set; }
        public string DataDir { get; set; }
        public string LibraryPath { get; set; }
        public string ServiceXmlPath { get; set; }
        public string LocalUrl { get { return "http://localhost:" + Port + "/"; } }
    }

    public static class ConfigResolver
    {
        public const string DefaultServiceName = "MovieCatalogService";
        public const int DefaultPort = 3000;

        public static TrayConfiguration Resolve(
            string trayBaseDir = null,
            string programDataOverride = null,
            Func<string, string> envGetter = null)
        {
            Func<string, string> getEnv = envGetter ?? Environment.GetEnvironmentVariable;
            string programData = !string.IsNullOrWhiteSpace(programDataOverride)
                ? programDataOverride
                : Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
            if (string.IsNullOrWhiteSpace(programData))
            {
                programData = getEnv("ProgramData") ?? @"C:\ProgramData";
            }

            string programDataRoot = Path.Combine(programData, "MovieCatalog");
            var cfg = new TrayConfiguration
            {
                ServiceName = DefaultServiceName,
                PipeName = PipeProtocol.DefaultPipeName,
                Port = DefaultPort,
                ProgramDataRoot = programDataRoot,
                ConfigPath = Path.Combine(programDataRoot, "config.json"),
                LogDir = Path.Combine(programDataRoot, "logs"),
                DataDir = Path.Combine(programDataRoot, "data"),
                LibraryPath = Path.Combine(programDataRoot, "Library"),
                ServiceXmlPath = ResolveServiceXmlPath(trayBaseDir)
            };

            string xmlPort = null;
            if (!string.IsNullOrWhiteSpace(cfg.ServiceXmlPath) && File.Exists(cfg.ServiceXmlPath))
            {
                ReadServiceXml(cfg.ServiceXmlPath, cfg, out xmlPort);
            }

            // config.json port if valid (lower precedence than env PORT)
            if (!string.IsNullOrWhiteSpace(cfg.ConfigPath) && File.Exists(cfg.ConfigPath))
            {
                int jsonPort;
                if (TryReadPortFromConfigJson(cfg.ConfigPath, out jsonPort))
                {
                    cfg.Port = jsonPort;
                }
            }

            // Service XML <env name="PORT"> overrides config.json (matches server/config.js env > config.json)
            int parsedXmlPort;
            if (!string.IsNullOrWhiteSpace(xmlPort) &&
                int.TryParse(xmlPort, out parsedXmlPort) &&
                parsedXmlPort >= 1 && parsedXmlPort <= 65535)
            {
                cfg.Port = parsedXmlPort;
            }

            // Process env overrides for isolated tests
            string envPipe = getEnv("MOVIECATALOG_PIPE_NAME");
            if (!string.IsNullOrWhiteSpace(envPipe))
            {
                cfg.PipeName = envPipe.Trim();
            }

            string envLogDir = getEnv("MOVIECATALOG_LOG_DIR");
            if (!string.IsNullOrWhiteSpace(envLogDir))
            {
                cfg.LogDir = envLogDir.Trim();
            }

            string envPort = getEnv("MOVIECATALOG_PORT");
            int parsedEnvPort;
            if (!string.IsNullOrWhiteSpace(envPort) &&
                int.TryParse(envPort, out parsedEnvPort) &&
                parsedEnvPort >= 1 && parsedEnvPort <= 65535)
            {
                cfg.Port = parsedEnvPort;
            }

            return cfg;
        }

        private static string ResolveServiceXmlPath(string trayBaseDir)
        {
            if (string.IsNullOrWhiteSpace(trayBaseDir))
            {
                trayBaseDir = AppContext.BaseDirectory;
            }
            try
            {
                string parent = Directory.GetParent(Path.GetFullPath(trayBaseDir).TrimEnd(Path.DirectorySeparatorChar))?.FullName;
                if (!string.IsNullOrWhiteSpace(parent))
                {
                    string candidate = Path.Combine(parent, "service", "MovieCatalogService.xml");
                    if (File.Exists(candidate)) return candidate;
                }
            }
            catch
            {
                // Ignore path probe failures
            }
            return string.Empty;
        }

        private static void ReadServiceXml(string xmlPath, TrayConfiguration cfg, out string xmlPort)
        {
            xmlPort = null;
            try
            {
                XDocument doc = XDocument.Load(xmlPath);
                XElement service = doc.Element("service");
                if (service == null) return;

                string idVal = service.Element("id")?.Value;
                if (!string.IsNullOrWhiteSpace(idVal)) cfg.ServiceName = idVal.Trim();

                string logPathVal = service.Element("logpath")?.Value;
                if (!string.IsNullOrWhiteSpace(logPathVal))
                {
                    cfg.LogDir = Environment.ExpandEnvironmentVariables(logPathVal.Trim());
                }

                foreach (XElement envNode in service.Elements("env"))
                {
                    string name = envNode.Attribute("name")?.Value;
                    string rawValue = envNode.Attribute("value")?.Value;
                    if (string.IsNullOrWhiteSpace(name) || rawValue == null) continue;
                    string val = Environment.ExpandEnvironmentVariables(rawValue.Trim());
                    switch (name.Trim())
                    {
                        case "CONFIG_PATH": if (val.Length > 0) cfg.ConfigPath = val; break;
                        case "LOG_DIR": if (val.Length > 0) cfg.LogDir = val; break;
                        case "DATA_DIR": if (val.Length > 0) cfg.DataDir = val; break;
                        case "LIBRARY_PATH": if (val.Length > 0) cfg.LibraryPath = val; break;
                        case "PIPE_NAME": if (val.Length > 0) cfg.PipeName = val; break;
                        case "PORT": if (val.Length > 0) xmlPort = val; break;
                    }
                }
            }
            catch
            {
                // Fall back cleanly to defaults if XML is unreadable or malformed
            }
        }

        public static bool TryReadPortFromConfigJson(string configPath, out int port)
        {
            port = 0;
            try
            {
                string raw = File.ReadAllText(configPath, Encoding.UTF8);
                if (raw.Length > 0 && raw[0] == '\uFEFF') raw = raw.Substring(1);
                Dictionary<string, object> obj = PipeJson.ParseObject(raw);
                object portObj;
                if (obj.TryGetValue("port", out portObj) && portObj is long)
                {
                    long p = (long)portObj;
                    if (p >= 1 && p <= 65535)
                    {
                        port = (int)p;
                        return true;
                    }
                }
            }
            catch
            {
                // Ignore parse failures and keep default port
            }
            return false;
        }
    }
}
