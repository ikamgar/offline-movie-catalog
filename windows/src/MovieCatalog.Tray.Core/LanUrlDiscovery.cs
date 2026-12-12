using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace MovieCatalog.Tray.Core
{
    public sealed class LanEndpoint
    {
        public string InterfaceName { get; set; }
        public string IpAddress { get; set; }
        public string Url { get; set; }
    }

    public sealed class NetworkInterfaceSnapshot
    {
        public string Name { get; set; }
        public string Description { get; set; }
        public NetworkInterfaceType Type { get; set; }
        public OperationalStatus Status { get; set; }
        public List<IPAddress> UnicastAddresses { get; set; }

        public NetworkInterfaceSnapshot()
        {
            UnicastAddresses = new List<IPAddress>();
        }
    }

    public static class LanUrlDiscovery
    {
        public const string ReachabilityNote =
            "Discovered active local interfaces only. Reachability from other devices depends on local LAN routing and Windows Firewall.";

        public static IReadOnlyList<LanEndpoint> DiscoverFromSystem(int port)
        {
            var snapshots = new List<NetworkInterfaceSnapshot>();
            try
            {
                foreach (NetworkInterface nic in NetworkInterface.GetAllNetworkInterfaces())
                {
                    var snap = new NetworkInterfaceSnapshot
                    {
                        Name = nic.Name,
                        Description = nic.Description,
                        Type = nic.NetworkInterfaceType,
                        Status = nic.OperationalStatus
                    };
                    try
                    {
                        IPInterfaceProperties props = nic.GetIPProperties();
                        foreach (UnicastIPAddressInformation addr in props.UnicastAddresses)
                        {
                            if (addr.Address != null)
                            {
                                snap.UnicastAddresses.Add(addr.Address);
                            }
                        }
                    }
                    catch
                    {
                        // Skip adapter properties that cannot be queried
                    }
                    snapshots.Add(snap);
                }
            }
            catch
            {
                return Array.Empty<LanEndpoint>();
            }
            return FilterLanUrls(snapshots, port);
        }

        public static IReadOnlyList<LanEndpoint> FilterLanUrls(IEnumerable<NetworkInterfaceSnapshot> interfaces, int port)
        {
            if (interfaces == null || port < 1 || port > 65535)
            {
                return Array.Empty<LanEndpoint>();
            }

            var results = new List<LanEndpoint>();
            var seenIps = new HashSet<string>(StringComparer.Ordinal);

            foreach (NetworkInterfaceSnapshot nic in interfaces)
            {
                if (nic == null) continue;
                if (nic.Status != OperationalStatus.Up) continue;
                if (nic.Type == NetworkInterfaceType.Loopback || nic.Type == NetworkInterfaceType.Tunnel) continue;
                if (IsVirtualTransitionDescription(nic.Description)) continue;

                foreach (IPAddress ip in nic.UnicastAddresses ?? Enumerable.Empty<IPAddress>())
                {
                    if (!IsUsableLanIpv4(ip)) continue;
                    string ipStr = ip.ToString();
                    if (!seenIps.Add(ipStr)) continue;

                    results.Add(new LanEndpoint
                    {
                        InterfaceName = string.IsNullOrWhiteSpace(nic.Name) ? "LAN" : nic.Name.Trim(),
                        IpAddress = ipStr,
                        Url = "http://" + ipStr + ":" + port + "/"
                    });
                }
            }

            results.Sort((a, b) =>
            {
                int c = string.Compare(a.InterfaceName, b.InterfaceName, StringComparison.OrdinalIgnoreCase);
                return c != 0 ? c : string.Compare(a.IpAddress, b.IpAddress, StringComparison.Ordinal);
            });
            return results;
        }

        public static bool IsUsableLanIpv4(IPAddress ip)
        {
            if (ip == null || ip.AddressFamily != AddressFamily.InterNetwork) return false;
            if (IPAddress.IsLoopback(ip)) return false;

            byte[] b = ip.GetAddressBytes();
            if (b.Length != 4) return false;

            // 0.0.0.0/8 (unspecified / "this network")
            if (b[0] == 0) return false;
            // 127.0.0.0/8 (loopback)
            if (b[0] == 127) return false;
            // 169.254.0.0/16 (APIPA link-local)
            if (b[0] == 169 && b[1] == 254) return false;
            // 224.0.0.0 - 255.255.255.255 (multicast, reserved, broadcast)
            if (b[0] >= 224) return false;

            return true;
        }

        private static bool IsVirtualTransitionDescription(string description)
        {
            if (string.IsNullOrWhiteSpace(description)) return false;
            string d = description.ToLowerInvariant();
            return d.Contains("loopback") || d.Contains("teredo") || d.Contains("isatap") || d.Contains("6to4");
        }
    }
}
