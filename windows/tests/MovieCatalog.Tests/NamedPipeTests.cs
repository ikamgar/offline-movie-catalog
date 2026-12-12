using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using MovieCatalog.PipeCore;
using Xunit;

namespace MovieCatalog.Tests
{
    public sealed class NamedPipeTests
    {
        [Fact]
        public void PipeProtocol_ValidatesAllowListProtocolVersionAndRejectsBadPayloads()
        {
            byte[] validPing = PipeProtocol.BuildRequestBytes(PipeProtocol.CmdPing, "req-1");
            PipeValidationResult okPing = PipeProtocol.ValidateRequestBytes(validPing);
            Assert.True(okPing.IsValid);
            Assert.Equal(PipeProtocol.CmdPing, okPing.Request.Command);

            byte[] badVer = PipeProtocol.BuildRequestBytes(PipeProtocol.CmdGetStatus, "req-2", protocolVersion: 99);
            PipeValidationResult resBadVer = PipeProtocol.ValidateRequestBytes(badVer);
            Assert.False(resBadVer.IsValid);
            Assert.Equal("UNSUPPORTED_PROTOCOL", resBadVer.ErrorCode);

            byte[] unknownCmd = Encoding.UTF8.GetBytes("{\"protocolVersion\":1,\"command\":\"exec_shell\"}");
            PipeValidationResult resUnknown = PipeProtocol.ValidateRequestBytes(unknownCmd);
            Assert.False(resUnknown.IsValid);
            Assert.Equal("UNKNOWN_COMMAND", resUnknown.ErrorCode);

            byte[] extraArgs = Encoding.UTF8.GetBytes("{\"protocolVersion\":1,\"command\":\"get_status\",\"args\":{\"path\":\"C:\\\\Windows\"}}");
            PipeValidationResult resArgs = PipeProtocol.ValidateRequestBytes(extraArgs);
            Assert.False(resArgs.IsValid);
            Assert.Equal("INVALID_ARGUMENTS", resArgs.ErrorCode);

            byte[] extraField = Encoding.UTF8.GetBytes("{\"protocolVersion\":1,\"command\":\"ping\",\"username\":\"admin\"}");
            PipeValidationResult resExtra = PipeProtocol.ValidateRequestBytes(extraField);
            Assert.False(resExtra.IsValid);
            Assert.Equal("INVALID_ARGUMENTS", resExtra.ErrorCode);

            byte[] malformed = Encoding.UTF8.GetBytes("{not-json");
            PipeValidationResult resMalformed = PipeProtocol.ValidateRequestBytes(malformed);
            Assert.False(resMalformed.IsValid);
            Assert.Equal("MALFORMED_REQUEST", resMalformed.ErrorCode);
        }

        [Fact]
        public void PipeSecurity_EnforcesRestrictiveAclWithoutEveryoneOrUserCreateInstance()
        {
            PipeSecurity ps = NamedPipeSecurity.BuildPipeSecurity(new PipeSecurityOptions());
            AuthorizationRuleCollection rules = ps.GetAccessRules(true, false, typeof(SecurityIdentifier));

            var worldSid = new SecurityIdentifier(WellKnownSidType.WorldSid, null);
            var anonSid = new SecurityIdentifier(WellKnownSidType.AnonymousSid, null);
            var netSid = new SecurityIdentifier(WellKnownSidType.NetworkSid, null);
            var usersSid = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);

            bool hasAnonDeny = false;
            bool hasNetDeny = false;
            bool hasUsersReadWriteOnly = false;

            foreach (PipeAccessRule rule in rules)
            {
                Assert.False(rule.IdentityReference.Equals(worldSid), "World (Everyone) must never appear in Pipe ACL.");
                if (rule.IdentityReference.Equals(anonSid) && rule.AccessControlType == AccessControlType.Deny) hasAnonDeny = true;
                if (rule.IdentityReference.Equals(netSid) && rule.AccessControlType == AccessControlType.Deny) hasNetDeny = true;
                if (rule.IdentityReference.Equals(usersSid) && rule.AccessControlType == AccessControlType.Allow)
                {
                    Assert.Equal(0, (int)(rule.PipeAccessRights & PipeAccessRights.CreateNewInstance));
                    Assert.Equal(0, (int)(rule.PipeAccessRights & PipeAccessRights.ChangePermissions));
                    Assert.Equal(0, (int)(rule.PipeAccessRights & PipeAccessRights.TakeOwnership));
                    hasUsersReadWriteOnly = true;
                }
            }

            Assert.True(hasAnonDeny);
            Assert.True(hasNetDeny);
            Assert.True(hasUsersReadWriteOnly);
        }

        [Fact]
        public async Task RealWindowsNamedPipe_AuthorizedCommands_Malformed_Oversized_AndDisconnectsWorkSafely()
        {
            string pipeName = "MovieCatalogTestPipe_" + Guid.NewGuid().ToString("N");
            int handlerCalls = 0;

            using (var server = new WindowsNamedPipeServer(pipeName, (req, ct) =>
            {
                Interlocked.Increment(ref handlerCalls);
                return Task.FromResult(new PipeCommandResponse
                {
                    Ok = true,
                    Data = new Dictionary<string, object>
                    {
                        { "serviceReady", true },
                        { "commandEcho", req.Command }
                    }
                });
            }))
            {
                server.Start();
                var client = new WindowsNamedPipeClient(pipeName, connectTimeoutMs: 1500);

                PipeClientResult ping = await client.SendCommandAsync(PipeProtocol.CmdPing);
                Assert.True(ping.PipeAvailable);
                Assert.True(ping.Ok);
                Assert.True((bool)ping.Data["alive"]);

                PipeClientResult status = await client.SendCommandAsync(PipeProtocol.CmdGetStatus);
                Assert.True(status.Ok);
                Assert.True((bool)status.Data["serviceReady"]);
                Assert.Equal(1, handlerCalls);

                PipeClientResult badProto = await client.SendRawRequestAsync(
                    PipeProtocol.BuildRequestBytes(PipeProtocol.CmdGetStatus, "r1", protocolVersion: 2));
                Assert.False(badProto.Ok);
                Assert.Equal("UNSUPPORTED_PROTOCOL", badProto.Code);

                PipeClientResult malformed = await client.SendRawRequestAsync(Encoding.UTF8.GetBytes("{bad"));
                Assert.False(malformed.Ok);
                Assert.Equal("MALFORMED_REQUEST", malformed.Code);

                // Oversized frame header (> 64 KB) rejected cleanly
                using (var rawPipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification))
                {
                    await rawPipe.ConnectAsync(1500);
                    byte[] oversizedLen = BitConverter.GetBytes(PipeProtocol.MaxRequestBytes + 1024);
                    if (!BitConverter.IsLittleEndian) Array.Reverse(oversizedLen);
                    await rawPipe.WriteAsync(oversizedLen, 0, 4);
                    await rawPipe.FlushAsync();

                    byte[] errFrame = await PipeProtocol.ReadFrameAsync(rawPipe, PipeProtocol.MaxResponseBytes, 1500, CancellationToken.None);
                    Assert.NotNull(errFrame);
                    string errJson = Encoding.UTF8.GetString(errFrame);
                    Assert.Contains("MESSAGE_TOO_LARGE", errJson);
                }

                // Abrupt disconnect mid-frame must not crash or hang the server
                using (var rawPipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification))
                {
                    await rawPipe.ConnectAsync(1500);
                    byte[] hdr = BitConverter.GetBytes(100);
                    if (!BitConverter.IsLittleEndian) Array.Reverse(hdr);
                    await rawPipe.WriteAsync(hdr, 0, 4);
                    await rawPipe.WriteAsync(new byte[] { 1, 2, 3 }, 0, 3);
                    await rawPipe.FlushAsync();
                }

                // Server remains healthy immediately after abrupt disconnect
                PipeClientResult postDisconnectPing = await client.SendCommandAsync(PipeProtocol.CmdPing);
                Assert.True(postDisconnectPing.Ok);
            }
        }

        [Fact]
        public async Task RealWindowsNamedPipe_KernelAclDeniesBlockedClientSid()
        {
            string pipeName = "MovieCatalogAclDenyPipe_" + Guid.NewGuid().ToString("N");
            SecurityIdentifier currentUserSid;
            using (var id = WindowsIdentity.GetCurrent())
            {
                currentUserSid = id.User;
            }

            var secOpts = new PipeSecurityOptions();
            secOpts.DeniedSids.Add(currentUserSid);

            bool handlerCalled = false;
            using (var server = new WindowsNamedPipeServer(pipeName, (req, ct) =>
            {
                handlerCalled = true;
                return Task.FromResult(new PipeCommandResponse { Ok = true });
            }, secOpts))
            {
                server.Start();
                var customClient = new WindowsNamedPipeClient(pipeName, connectTimeoutMs: 1500);
                PipeClientResult res = await customClient.SendCommandAsync(PipeProtocol.CmdGetStatus);
                Assert.False(res.Ok);
                Assert.True(res.PipeAvailable);
                Assert.Equal("UNAUTHORIZED", res.Code);
                Assert.Contains("denied", res.Error, StringComparison.OrdinalIgnoreCase);
                Assert.False(handlerCalled);
            }
        }

        [Fact]
        public async Task RealWindowsNamedPipe_ServerIdentityCheckReturnsUnauthorizedAndSkipsHandler()
        {
            string pipeName = "MovieCatalogUnauthPipe_" + Guid.NewGuid().ToString("N");
            bool handlerCalled = false;
            using (var server = new WindowsNamedPipeServer(pipeName, (req, ct) =>
            {
                handlerCalled = true;
                return Task.FromResult(new PipeCommandResponse { Ok = true });
            }))
            {
                server.AuthorizerForTest = clientIdentity =>
                    PipeAuthorizationResult.Deny(
                        clientIdentity != null && clientIdentity.User != null ? clientIdentity.User.Value : "unknown",
                        "Simulated unauthorized client identity.");
                server.Start();

                var customClient = new WindowsNamedPipeClient(pipeName, connectTimeoutMs: 1500);
                PipeClientResult res = await customClient.SendCommandAsync(PipeProtocol.CmdGetStatus);
                Assert.True(res.PipeAvailable);
                Assert.False(res.Ok);
                Assert.Equal("UNAUTHORIZED", res.Code);
                Assert.Contains("unauthorized", res.Error, StringComparison.OrdinalIgnoreCase);
                Assert.False(handlerCalled);
            }
        }

        [Fact]
        public void AuthorizeClientIdentity_RejectsUnlistedOrDeniedIdentity()
        {
            using (var id = WindowsIdentity.GetCurrent())
            {
                var restrictOpts = new PipeSecurityOptions
                {
                    AllowCurrentProcessUser = false,
                    AllowUsersGroup = false,
                    AllowInteractive = false,
                    AllowAdministrators = false
                };
                restrictOpts.DeniedSids.Add(id.User);

                PipeAuthorizationResult denied = NamedPipeSecurity.AuthorizeClientIdentity(id, id.User, restrictOpts);
                Assert.False(denied.IsAuthorized);

                PipeAuthorizationResult allowed = NamedPipeSecurity.AuthorizeClientIdentity(id, id.User, new PipeSecurityOptions());
                Assert.True(allowed.IsAuthorized);
            }
        }

        [Fact]
        public async Task NamedPipeClient_HandlesUnavailableServicePipeWithoutHanging()
        {
            string missingPipe = "MovieCatalogNonExistentPipe_" + Guid.NewGuid().ToString("N");
            var client = new WindowsNamedPipeClient(missingPipe, connectTimeoutMs: 250);
            PipeClientResult res = await client.SendCommandAsync(PipeProtocol.CmdGetStatus);
            Assert.False(res.PipeAvailable);
            Assert.False(res.Ok);
            Assert.Equal("PIPE_UNAVAILABLE", res.Code);
        }
    }
}
