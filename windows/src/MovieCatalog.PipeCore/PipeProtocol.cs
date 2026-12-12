using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace MovieCatalog.PipeCore
{
    public sealed class PipeFrameException : Exception
    {
        public string ErrorCode { get; private set; }

        public PipeFrameException(string errorCode, string message) : base(message)
        {
            ErrorCode = errorCode;
        }
    }

    public sealed class ValidatedPipeRequest
    {
        public int ProtocolVersion { get; set; }
        public string Command { get; set; }
        public string RequestId { get; set; }
    }

    public sealed class PipeValidationResult
    {
        public bool IsValid { get; private set; }
        public string ErrorCode { get; private set; }
        public string ErrorMessage { get; private set; }
        public string RequestId { get; private set; }
        public ValidatedPipeRequest Request { get; private set; }

        public static PipeValidationResult Valid(ValidatedPipeRequest req)
        {
            return new PipeValidationResult
            {
                IsValid = true,
                RequestId = req.RequestId,
                Request = req
            };
        }

        public static PipeValidationResult Invalid(string code, string message, string requestId)
        {
            return new PipeValidationResult
            {
                IsValid = false,
                ErrorCode = code,
                ErrorMessage = message,
                RequestId = requestId
            };
        }
    }

    public static class PipeProtocol
    {
        public const string DefaultPipeName = "MovieCatalogServicePipe";
        public const int ProtocolVersion = 1;
        public const int MaxRequestBytes = 65536;
        public const int MaxResponseBytes = 262144;
        public const int ConnectTimeoutMs = 1500;
        public const int ReadTimeoutMs = 2000;
        public const int WriteTimeoutMs = 2000;

        public const string CmdPing = "ping";
        public const string CmdGetStatus = "get_status";
        public const string CmdGetDiagnosticsSummary = "get_diagnostics_summary";

        private static readonly HashSet<string> AllowedCommands = new HashSet<string>(StringComparer.Ordinal)
        {
            CmdPing,
            CmdGetStatus,
            CmdGetDiagnosticsSummary
        };

        private static readonly HashSet<string> AllowedKeys = new HashSet<string>(StringComparer.Ordinal)
        {
            "protocolVersion",
            "command",
            "requestId",
            "args"
        };

        public static bool IsAllowedCommand(string command)
        {
            return !string.IsNullOrEmpty(command) && AllowedCommands.Contains(command);
        }

        public static PipeValidationResult ValidateRequestBytes(byte[] payloadBytes)
        {
            if (payloadBytes == null || payloadBytes.Length == 0)
            {
                return PipeValidationResult.Invalid("MALFORMED_REQUEST", "Empty request payload.", string.Empty);
            }
            if (payloadBytes.Length > MaxRequestBytes)
            {
                return PipeValidationResult.Invalid("MESSAGE_TOO_LARGE", "Request exceeds maximum allowed size.", string.Empty);
            }

            string jsonText;
            try
            {
                var utf8Strict = new UTF8Encoding(false, true);
                jsonText = utf8Strict.GetString(payloadBytes);
            }
            catch (DecoderFallbackException)
            {
                return PipeValidationResult.Invalid("MALFORMED_REQUEST", "Invalid UTF-8 encoding in request.", string.Empty);
            }

            Dictionary<string, object> obj;
            try
            {
                obj = PipeJson.ParseObject(jsonText);
            }
            catch (PipeJsonException ex)
            {
                return PipeValidationResult.Invalid("MALFORMED_REQUEST", ex.Message, string.Empty);
            }

            string safeReqId = string.Empty;
            object rawReqId;
            if (obj.TryGetValue("requestId", out rawReqId) && rawReqId != null)
            {
                var idStr = rawReqId as string;
                if (idStr == null || idStr.Length > 64 || !IsSafeRequestId(idStr))
                {
                    return PipeValidationResult.Invalid("INVALID_ARGUMENTS", "Invalid requestId format.", string.Empty);
                }
                safeReqId = idStr;
            }

            foreach (string key in obj.Keys)
            {
                if (!AllowedKeys.Contains(key))
                {
                    return PipeValidationResult.Invalid("INVALID_ARGUMENTS", "Unexpected field in request: " + key, safeReqId);
                }
            }

            object rawVersion;
            if (!obj.TryGetValue("protocolVersion", out rawVersion) || rawVersion == null || !(rawVersion is long))
            {
                return PipeValidationResult.Invalid("UNSUPPORTED_PROTOCOL", "Missing or invalid integer protocolVersion.", safeReqId);
            }
            long versionVal = (long)rawVersion;
            if (versionVal != ProtocolVersion)
            {
                return PipeValidationResult.Invalid(
                    "UNSUPPORTED_PROTOCOL",
                    "Unsupported protocolVersion. Expected " + ProtocolVersion + ".",
                    safeReqId);
            }

            object rawCmd;
            if (!obj.TryGetValue("command", out rawCmd) || !(rawCmd is string))
            {
                return PipeValidationResult.Invalid("UNKNOWN_COMMAND", "Missing or invalid command string.", safeReqId);
            }
            string cmd = (string)rawCmd;
            if (!IsAllowedCommand(cmd))
            {
                return PipeValidationResult.Invalid("UNKNOWN_COMMAND", "Command is not allow-listed.", safeReqId);
            }

            object rawArgs;
            if (obj.TryGetValue("args", out rawArgs) && rawArgs != null)
            {
                var argsDict = rawArgs as Dictionary<string, object>;
                if (argsDict == null || argsDict.Count > 0)
                {
                    return PipeValidationResult.Invalid("INVALID_ARGUMENTS", "Commands do not accept arbitrary arguments.", safeReqId);
                }
            }

            return PipeValidationResult.Valid(new ValidatedPipeRequest
            {
                ProtocolVersion = ProtocolVersion,
                Command = cmd,
                RequestId = safeReqId
            });
        }

        private static bool IsSafeRequestId(string id)
        {
            for (int i = 0; i < id.Length; i++)
            {
                char c = id[i];
                bool ok = (c >= 'a' && c <= 'z') ||
                          (c >= 'A' && c <= 'Z') ||
                          (c >= '0' && c <= '9') ||
                          c == '-' || c == '_';
                if (!ok) return false;
            }
            return true;
        }

        public static byte[] BuildRequestBytes(string command, string requestId = null, int protocolVersion = ProtocolVersion)
        {
            var dict = new Dictionary<string, object>(StringComparer.Ordinal)
            {
                { "protocolVersion", protocolVersion },
                { "command", command ?? string.Empty }
            };
            if (!string.IsNullOrEmpty(requestId))
            {
                dict["requestId"] = requestId;
            }
            return Encoding.UTF8.GetBytes(PipeJson.Serialize(dict));
        }

        public static byte[] BuildSuccessResponseBytes(string command, string requestId, IDictionary<string, object> data)
        {
            var dict = new Dictionary<string, object>(StringComparer.Ordinal)
            {
                { "ok", true },
                { "protocolVersion", ProtocolVersion },
                { "command", command ?? string.Empty },
                { "requestId", requestId ?? string.Empty },
                { "data", data ?? new Dictionary<string, object>() }
            };
            return Encoding.UTF8.GetBytes(PipeJson.Serialize(dict));
        }

        public static byte[] BuildErrorResponseBytes(string code, string error, string requestId = null, string command = null)
        {
            var dict = new Dictionary<string, object>(StringComparer.Ordinal)
            {
                { "ok", false },
                { "protocolVersion", ProtocolVersion },
                { "code", code ?? "ERROR" },
                { "error", error ?? "Request rejected" }
            };
            if (!string.IsNullOrEmpty(command)) dict["command"] = command;
            if (!string.IsNullOrEmpty(requestId)) dict["requestId"] = requestId;
            return Encoding.UTF8.GetBytes(PipeJson.Serialize(dict));
        }

        public static async Task WriteFrameAsync(Stream stream, byte[] payload, int maxBytes, int timeoutMs, CancellationToken ct)
        {
            if (payload == null) throw new ArgumentNullException("payload");
            if (payload.Length <= 0 || payload.Length > maxBytes)
            {
                throw new PipeFrameException("MESSAGE_TOO_LARGE", "Frame payload size out of bounds.");
            }

            byte[] lenBytes = BitConverter.GetBytes(payload.Length);
            if (!BitConverter.IsLittleEndian) Array.Reverse(lenBytes);

            using (var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                timeoutCts.CancelAfter(timeoutMs);
                await stream.WriteAsync(lenBytes, 0, 4, timeoutCts.Token).ConfigureAwait(false);
                await stream.WriteAsync(payload, 0, payload.Length, timeoutCts.Token).ConfigureAwait(false);
                await stream.FlushAsync(timeoutCts.Token).ConfigureAwait(false);
            }
        }

        /// <summary>
        /// Reads one length-prefixed frame. Returns null on clean EOF before the header.
        /// Rejects oversized frame headers before allocating a buffer.
        /// </summary>
        public static async Task<byte[]> ReadFrameAsync(Stream stream, int maxBytes, int timeoutMs, CancellationToken ct)
        {
            byte[] lenBuf = new byte[4];
            using (var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                timeoutCts.CancelAfter(timeoutMs);
                int headerRead = await ReadExactOrEofAsync(stream, lenBuf, 4, timeoutCts.Token).ConfigureAwait(false);
                if (headerRead == 0)
                {
                    return null; // Clean disconnect
                }
                if (headerRead < 4)
                {
                    throw new PipeFrameException("MALFORMED_REQUEST", "Truncated frame length header.");
                }

                if (!BitConverter.IsLittleEndian) Array.Reverse(lenBuf);
                int length = BitConverter.ToInt32(lenBuf, 0);
                if (length <= 0 || length > maxBytes)
                {
                    throw new PipeFrameException(
                        length > maxBytes ? "MESSAGE_TOO_LARGE" : "MALFORMED_REQUEST",
                        "Frame length out of allowed bounds: " + length);
                }

                byte[] payload = new byte[length];
                int bodyRead = await ReadExactOrEofAsync(stream, payload, length, timeoutCts.Token).ConfigureAwait(false);
                if (bodyRead < length)
                {
                    throw new PipeFrameException("MALFORMED_REQUEST", "Client disconnected mid-frame.");
                }
                return payload;
            }
        }

        private static async Task<int> ReadExactOrEofAsync(Stream stream, byte[] buffer, int count, CancellationToken ct)
        {
            int offset = 0;
            while (offset < count)
            {
                int read = await stream.ReadAsync(buffer, offset, count - offset, ct).ConfigureAwait(false);
                if (read == 0)
                {
                    return offset;
                }
                offset += read;
            }
            return offset;
        }
    }
}
