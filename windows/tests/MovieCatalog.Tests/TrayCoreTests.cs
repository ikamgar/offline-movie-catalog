using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using MovieCatalog.Tray.Core;
using Xunit;

namespace MovieCatalog.Tests
{
    public sealed class TrayCoreTests
    {
        [Fact]
        public void LanUrlDiscovery_ExcludesLoopbackDisconnectedApipaTunnelUnspecifiedAndMulticast()
        {
            var nics = new List<NetworkInterfaceSnapshot>
            {
                new NetworkInterfaceSnapshot
                {
                    Name = "Ethernet",
                    Description = "Intel(R) Ethernet Connection",
                    Type = NetworkInterfaceType.Ethernet,
                    Status = OperationalStatus.Up,
                    UnicastAddresses = new List<IPAddress>
                    {
                        IPAddress.Parse("192.168.1.50"),
                        IPAddress.Parse("169.254.10.20"), // APIPA - exclude
                        IPAddress.Parse("224.0.0.1"),     // Multicast - exclude
                        IPAddress.IPv6Loopback            // IPv6 - exclude
                    }
                },
                new NetworkInterfaceSnapshot
                {
                    Name = "Wi-Fi",
                    Description = "Disconnected Wi-Fi",
                    Type = NetworkInterfaceType.Wireless80211,
                    Status = OperationalStatus.Down,
                    UnicastAddresses = new List<IPAddress> { IPAddress.Parse("192.168.1.99") }
                },
                new NetworkInterfaceSnapshot
                {
                    Name = "Loopback",
                    Description = "Software Loopback Interface",
                    Type = NetworkInterfaceType.Loopback,
                    Status = OperationalStatus.Up,
                    UnicastAddresses = new List<IPAddress> { IPAddress.Loopback }
                },
                new NetworkInterfaceSnapshot
                {
                    Name = "Teredo",
                    Description = "Microsoft Teredo Tunneling Adapter",
                    Type = NetworkInterfaceType.Tunnel,
                    Status = OperationalStatus.Up,
                    UnicastAddresses = new List<IPAddress> { IPAddress.Parse("10.0.0.5") }
                },
                new NetworkInterfaceSnapshot
                {
                    Name = "Wi-Fi 2",
                    Description = "Active LAN Wi-Fi",
                    Type = NetworkInterfaceType.Wireless80211,
                    Status = OperationalStatus.Up,
                    UnicastAddresses = new List<IPAddress>
                    {
                        IPAddress.Any,                    // 0.0.0.0 - exclude
                        IPAddress.Parse("10.20.30.40")
                    }
                }
            };

            IReadOnlyList<LanEndpoint> urls = LanUrlDiscovery.FilterLanUrls(nics, 4123);
            Assert.Equal(2, urls.Count);
            Assert.Equal("http://192.168.1.50:4123/", urls[0].Url);
            Assert.Equal("http://10.20.30.40:4123/", urls[1].Url);
        }

        [Fact]
        public void ConfigResolver_ReadsBomConfigJsonAndServiceXmlWithCorrectPrecedence()
        {
            string tmp = Path.Combine(Path.GetTempPath(), "mc-cfg-test-" + Guid.NewGuid().ToString("N"));
            string trayDir = Path.Combine(tmp, "pkg", "tray");
            string svcDir = Path.Combine(tmp, "pkg", "service");
            string progData = Path.Combine(tmp, "progdata");
            string appData = Path.Combine(progData, "MovieCatalog");
            Directory.CreateDirectory(trayDir);
            Directory.CreateDirectory(svcDir);
            Directory.CreateDirectory(appData);

            try
            {
                string cfgFile = Path.Combine(appData, "config.json");
                File.WriteAllText(cfgFile, "\uFEFF{\"port\": 4567}");
                string xmlFile = Path.Combine(svcDir, "MovieCatalogService.xml");
                File.WriteAllText(xmlFile,
                    "<service><id>MovieCatalogService</id><logpath>" +
                    Path.Combine(appData, "custom-logs") +
                    "</logpath><env name=\"CONFIG_PATH\" value=\"" + cfgFile + "\"/></service>");

                TrayConfiguration resolved = ConfigResolver.Resolve(trayDir, progData, _ => null);
                Assert.Equal("MovieCatalogService", resolved.ServiceName);
                Assert.Equal(4567, resolved.Port);
                Assert.Equal("http://localhost:4567/", resolved.LocalUrl);
                Assert.Equal(Path.Combine(appData, "custom-logs"), resolved.LogDir);
            }
            finally
            {
                Directory.Delete(tmp, true);
            }
        }

        [Fact]
        public void LogReader_HandlesMissingDirAndRedactsSecretsBoundedly()
        {
            string missing = Path.Combine(Path.GetTempPath(), "mc-missing-logs-" + Guid.NewGuid().ToString("N"));
            LogReadResult missingRes = LogReader.ReadBoundedExcerpt(missing);
            Assert.False(missingRes.DirectoryExists);
            Assert.False(missingRes.Accessible);

            string tmp = Path.Combine(Path.GetTempPath(), "mc-logs-test-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tmp);
            try
            {
                string logPath = Path.Combine(tmp, "app-20261211.log");
                File.WriteAllText(logPath,
                    "2026-12-11T10:00:00Z INFO  listening on port 3000\n" +
                    "2026-12-11T10:00:01Z WARN  Bearer secretToken123 password=MySecret!\n");

                LogReadResult res = LogReader.ReadBoundedExcerpt(tmp, maxLines: 10);
                Assert.True(res.DirectoryExists);
                Assert.True(res.Accessible);
                Assert.Equal(2, res.Lines.Count);
                Assert.DoesNotContain("secretToken123", res.Lines[1]);
                Assert.DoesNotContain("MySecret!", res.Lines[1]);
                Assert.Contains("[redacted]", res.Lines[1]);
            }
            finally
            {
                Directory.Delete(tmp, true);
            }
        }

        [Fact]
        public void SingleInstanceGuard_BlocksDuplicateInSameSessionAndReleasesOnDispose()
        {
            string mutexName = @"Local\MovieCatalogTrayUnitTest_" + Guid.NewGuid().ToString("N");
            using (var first = new SingleInstanceGuard())
            {
                Assert.True(first.TryAcquire(mutexName));
                using (var second = new SingleInstanceGuard())
                {
                    Assert.False(second.TryAcquire(mutexName));
                }
            }

            using (var third = new SingleInstanceGuard())
            {
                Assert.True(third.TryAcquire(mutexName));
            }
        }
    }
}
