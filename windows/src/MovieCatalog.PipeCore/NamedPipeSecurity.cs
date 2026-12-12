using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace MovieCatalog.PipeCore
{
    public sealed class PipeSecurityOptions
    {
        public bool AllowUsersGroup { get; set; }
        public bool AllowInteractive { get; set; }
        public bool AllowCurrentProcessUser { get; set; }
        public bool AllowAdministrators { get; set; }
        public List<SecurityIdentifier> AdditionalAllowedSids { get; private set; }
        public List<SecurityIdentifier> DeniedSids { get; private set; }

        public PipeSecurityOptions()
        {
            AllowUsersGroup = true;
            AllowInteractive = true;
            AllowCurrentProcessUser = true;
            AllowAdministrators = true;
            AdditionalAllowedSids = new List<SecurityIdentifier>();
            DeniedSids = new List<SecurityIdentifier>();
        }
    }

    public sealed class PipeAuthorizationResult
    {
        public bool IsAuthorized { get; private set; }
        public string IdentitySummary { get; private set; }
        public string Reason { get; private set; }

        public static PipeAuthorizationResult Allow(string identitySummary)
        {
            return new PipeAuthorizationResult
            {
                IsAuthorized = true,
                IdentitySummary = identitySummary,
                Reason = string.Empty
            };
        }

        public static PipeAuthorizationResult Deny(string identitySummary, string reason)
        {
            return new PipeAuthorizationResult
            {
                IsAuthorized = false,
                IdentitySummary = identitySummary,
                Reason = reason
            };
        }
    }

    public static class NamedPipeSecurity
    {
        // Restrictive client access: read/write data + synchronize + read permissions.
        // Excludes CreateNewInstance, ChangePermissions, TakeOwnership, Delete.
        private const PipeAccessRights ClientReadWriteOnly =
            PipeAccessRights.ReadData |
            PipeAccessRights.WriteData |
            PipeAccessRights.ReadAttributes |
            PipeAccessRights.WriteAttributes |
            PipeAccessRights.ReadExtendedAttributes |
            PipeAccessRights.WriteExtendedAttributes |
            PipeAccessRights.Synchronize |
            PipeAccessRights.ReadPermissions;

        public static PipeSecurity BuildPipeSecurity(PipeSecurityOptions options)
        {
            var opts = options ?? new PipeSecurityOptions();
            var ps = new PipeSecurity();

            SecurityIdentifier currentUserSid;
            using (var current = WindowsIdentity.GetCurrent())
            {
                currentUserSid = current.User;
            }
            if (currentUserSid != null)
            {
                ps.SetOwner(currentUserSid);
                if (opts.AllowCurrentProcessUser)
                {
                    ps.AddAccessRule(new PipeAccessRule(currentUserSid, PipeAccessRights.FullControl, AccessControlType.Allow));
                }
            }

            var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
            ps.AddAccessRule(new PipeAccessRule(systemSid, PipeAccessRights.FullControl, AccessControlType.Allow));

            if (opts.AllowAdministrators)
            {
                var adminSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
                ps.AddAccessRule(new PipeAccessRule(adminSid, PipeAccessRights.FullControl, AccessControlType.Allow));
            }

            // Explicit deny rules evaluated before allow rules
            var anonSid = new SecurityIdentifier(WellKnownSidType.AnonymousSid, null);
            var netSid = new SecurityIdentifier(WellKnownSidType.NetworkSid, null);
            ps.AddAccessRule(new PipeAccessRule(anonSid, PipeAccessRights.FullControl, AccessControlType.Deny));
            ps.AddAccessRule(new PipeAccessRule(netSid, PipeAccessRights.FullControl, AccessControlType.Deny));

            foreach (var denied in opts.DeniedSids)
            {
                if (denied != null)
                {
                    ps.AddAccessRule(new PipeAccessRule(denied, PipeAccessRights.FullControl, AccessControlType.Deny));
                }
            }

            if (opts.AllowInteractive)
            {
                var interactiveSid = new SecurityIdentifier(WellKnownSidType.InteractiveSid, null);
                ps.AddAccessRule(new PipeAccessRule(interactiveSid, ClientReadWriteOnly, AccessControlType.Allow));
            }

            if (opts.AllowUsersGroup)
            {
                var usersSid = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
                ps.AddAccessRule(new PipeAccessRule(usersSid, ClientReadWriteOnly, AccessControlType.Allow));
            }

            foreach (var extra in opts.AdditionalAllowedSids)
            {
                if (extra != null)
                {
                    ps.AddAccessRule(new PipeAccessRule(extra, ClientReadWriteOnly, AccessControlType.Allow));
                }
            }

            return ps;
        }

        public static PipeAuthorizationResult AuthorizeClientIdentity(
            WindowsIdentity clientIdentity,
            SecurityIdentifier serverProcessSid,
            PipeSecurityOptions options)
        {
            if (clientIdentity == null)
            {
                return PipeAuthorizationResult.Deny("unknown", "Missing Windows identity.");
            }

            string sidValue = clientIdentity.User != null ? clientIdentity.User.Value : "no-sid";
            var opts = options ?? new PipeSecurityOptions();

            if (clientIdentity.IsAnonymous)
            {
                return PipeAuthorizationResult.Deny(sidValue, "Anonymous clients are rejected.");
            }
            if (clientIdentity.IsGuest)
            {
                return PipeAuthorizationResult.Deny(sidValue, "Guest clients are rejected.");
            }

            var networkSid = new SecurityIdentifier(WellKnownSidType.NetworkSid, null);
            if (IdentityHasSid(clientIdentity, networkSid))
            {
                return PipeAuthorizationResult.Deny(sidValue, "Network logon clients are rejected.");
            }

            foreach (var denied in opts.DeniedSids)
            {
                if (denied != null && IdentityHasSid(clientIdentity, denied))
                {
                    return PipeAuthorizationResult.Deny(sidValue, "Client identity explicitly denied.");
                }
            }

            var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
            if (IdentityHasSid(clientIdentity, systemSid))
            {
                return PipeAuthorizationResult.Allow(sidValue);
            }

            if (opts.AllowCurrentProcessUser && serverProcessSid != null &&
                clientIdentity.User != null && clientIdentity.User.Equals(serverProcessSid))
            {
                return PipeAuthorizationResult.Allow(sidValue);
            }

            if (opts.AllowAdministrators)
            {
                var adminSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
                if (IdentityHasSid(clientIdentity, adminSid))
                {
                    return PipeAuthorizationResult.Allow(sidValue);
                }
            }

            if (opts.AllowInteractive)
            {
                var interactiveSid = new SecurityIdentifier(WellKnownSidType.InteractiveSid, null);
                if (IdentityHasSid(clientIdentity, interactiveSid))
                {
                    return PipeAuthorizationResult.Allow(sidValue);
                }
            }

            if (opts.AllowUsersGroup)
            {
                var usersSid = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
                if (IdentityHasSid(clientIdentity, usersSid))
                {
                    return PipeAuthorizationResult.Allow(sidValue);
                }
            }

            foreach (var extra in opts.AdditionalAllowedSids)
            {
                if (extra != null && IdentityHasSid(clientIdentity, extra))
                {
                    return PipeAuthorizationResult.Allow(sidValue);
                }
            }

            return PipeAuthorizationResult.Deny(sidValue, "Client SID is not in the authorized local set.");
        }

        private static bool IdentityHasSid(WindowsIdentity identity, SecurityIdentifier target)
        {
            if (identity.User != null && identity.User.Equals(target)) return true;
            if (identity.Groups != null)
            {
                foreach (IdentityReference grp in identity.Groups)
                {
                    if (grp.Equals(target)) return true;
                }
            }
            return false;
        }
    }

    internal static class Win32NativePipe
    {
        private const uint PIPE_ACCESS_DUPLEX = 0x00000003;
        private const uint FILE_FLAG_OVERLAPPED = 0x40000000;
        private const uint FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;

        private const uint PIPE_TYPE_BYTE = 0x00000000;
        private const uint PIPE_READMODE_BYTE = 0x00000000;
        private const uint PIPE_WAIT = 0x00000000;
        private const uint PIPE_REJECT_REMOTE_CLIENTS = 0x00000008;

        [StructLayout(LayoutKind.Sequential)]
        private struct SECURITY_ATTRIBUTES
        {
            public int nLength;
            public IntPtr lpSecurityDescriptor;
            [MarshalAs(UnmanagedType.Bool)]
            public bool bInheritHandle;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern SafePipeHandle CreateNamedPipeW(
            string lpName,
            uint dwOpenMode,
            uint dwPipeMode,
            uint nMaxInstances,
            uint nOutBufferSize,
            uint nInBufferSize,
            uint nDefaultTimeOut,
            ref SECURITY_ATTRIBUTES lpSecurityAttributes);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetNamedPipeClientProcessId(SafePipeHandle Pipe, out uint ClientProcessId);

        public static NamedPipeServerStream CreateHardenedServerInstance(
            string pipeName,
            PipeSecurity security,
            bool isFirstInstance,
            int maxInstances)
        {
            string fullPath = @"\\.\pipe\" + pipeName;
            byte[] sdBytes = security.GetSecurityDescriptorBinaryForm();
            GCHandle sdHandle = GCHandle.Alloc(sdBytes, GCHandleType.Pinned);
            try
            {
                var sa = new SECURITY_ATTRIBUTES
                {
                    nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),
                    lpSecurityDescriptor = sdHandle.AddrOfPinnedObject(),
                    bInheritHandle = false
                };

                uint openMode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
                if (isFirstInstance) openMode |= FILE_FLAG_FIRST_PIPE_INSTANCE;

                uint pipeMode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;

                SafePipeHandle handle = CreateNamedPipeW(
                    fullPath,
                    openMode,
                    pipeMode,
                    (uint)maxInstances,
                    65536,
                    65536,
                    5000,
                    ref sa);

                if (handle.IsInvalid)
                {
                    int err = Marshal.GetLastWin32Error();
                    handle.Dispose();
                    throw new Win32Exception(err, "CreateNamedPipeW failed for '" + pipeName + "' (error " + err + ").");
                }

                return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
            }
            finally
            {
                sdHandle.Free();
            }
        }

        public static uint TryGetClientProcessId(NamedPipeServerStream serverStream)
        {
            uint pid;
            if (GetNamedPipeClientProcessId(serverStream.SafePipeHandle, out pid))
            {
                return pid;
            }
            return 0;
        }
    }
}
