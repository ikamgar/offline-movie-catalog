using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace MovieCatalog.PipeCore
{
    public sealed class PipeJsonException : Exception
    {
        public PipeJsonException(string message) : base(message) { }
    }

    /// <summary>
    /// Strict bounded RFC 8259 JSON parser and serializer compatible with both
    /// .NET Framework 4.8 and .NET 8 without external dependencies.
    /// </summary>
    public static class PipeJson
    {
        private const int MaxDepth = 8;

        public static Dictionary<string, object> ParseObject(string json)
        {
            if (json == null) throw new PipeJsonException("Empty JSON payload.");
            var parser = new Parser(json);
            object value = parser.ParseRoot();
            var dict = value as Dictionary<string, object>;
            if (dict == null) throw new PipeJsonException("JSON root must be an object.");
            return dict;
        }

        public static string Serialize(object value)
        {
            var sb = new StringBuilder(256);
            WriteValue(sb, value, 0);
            return sb.ToString();
        }

        private static void WriteValue(StringBuilder sb, object value, int depth)
        {
            if (depth > MaxDepth + 2)
            {
                throw new PipeJsonException("Serialization depth limit exceeded.");
            }
            if (value == null)
            {
                sb.Append("null");
                return;
            }
            if (value is bool)
            {
                sb.Append(((bool)value) ? "true" : "false");
                return;
            }
            if (value is string)
            {
                WriteString(sb, (string)value);
                return;
            }
            if (value is int || value is long || value is short || value is byte)
            {
                sb.Append(Convert.ToInt64(value, CultureInfo.InvariantCulture).ToString(CultureInfo.InvariantCulture));
                return;
            }
            if (value is double || value is float || value is decimal)
            {
                double d = Convert.ToDouble(value, CultureInfo.InvariantCulture);
                if (double.IsNaN(d) || double.IsInfinity(d))
                {
                    sb.Append("null");
                }
                else
                {
                    sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
                }
                return;
            }
            var dict = value as IDictionary;
            if (dict != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (DictionaryEntry entry in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteString(sb, Convert.ToString(entry.Key, CultureInfo.InvariantCulture) ?? string.Empty);
                    sb.Append(':');
                    WriteValue(sb, entry.Value, depth + 1);
                }
                sb.Append('}');
                return;
            }
            var list = value as IEnumerable;
            if (list != null)
            {
                sb.Append('[');
                bool first = true;
                foreach (object item in list)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteValue(sb, item, depth + 1);
                }
                sb.Append(']');
                return;
            }

            WriteString(sb, Convert.ToString(value, CultureInfo.InvariantCulture) ?? string.Empty);
        }

        private static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
        }

        private sealed class Parser
        {
            private readonly string _s;
            private int _pos;

            public Parser(string s)
            {
                _s = s;
                _pos = 0;
            }

            public object ParseRoot()
            {
                SkipWhitespace();
                if (_pos >= _s.Length) throw new PipeJsonException("Empty JSON input.");
                object val = ParseValue(0);
                SkipWhitespace();
                if (_pos != _s.Length) throw new PipeJsonException("Unexpected trailing JSON content.");
                return val;
            }

            private object ParseValue(int depth)
            {
                if (depth > MaxDepth) throw new PipeJsonException("JSON nesting depth exceeded.");
                SkipWhitespace();
                if (_pos >= _s.Length) throw new PipeJsonException("Unexpected end of JSON input.");
                char c = _s[_pos];
                switch (c)
                {
                    case '{': return ParseObjectInternal(depth + 1);
                    case '[': return ParseArrayInternal(depth + 1);
                    case '"': return ParseString();
                    case 't': ExpectLiteral("true"); return true;
                    case 'f': ExpectLiteral("false"); return false;
                    case 'n': ExpectLiteral("null"); return null;
                    default:
                        if (c == '-' || (c >= '0' && c <= '9')) return ParseNumber();
                        throw new PipeJsonException("Unexpected JSON token.");
                }
            }

            private Dictionary<string, object> ParseObjectInternal(int depth)
            {
                _pos++; // '{'
                var dict = new Dictionary<string, object>(StringComparer.Ordinal);
                SkipWhitespace();
                if (_pos < _s.Length && _s[_pos] == '}')
                {
                    _pos++;
                    return dict;
                }
                while (true)
                {
                    SkipWhitespace();
                    if (_pos >= _s.Length || _s[_pos] != '"')
                    {
                        throw new PipeJsonException("Expected JSON object key string.");
                    }
                    string key = ParseString();
                    SkipWhitespace();
                    if (_pos >= _s.Length || _s[_pos] != ':')
                    {
                        throw new PipeJsonException("Expected ':' after JSON object key.");
                    }
                    _pos++;
                    object val = ParseValue(depth);
                    dict[key] = val;
                    SkipWhitespace();
                    if (_pos >= _s.Length) throw new PipeJsonException("Unterminated JSON object.");
                    char sep = _s[_pos++];
                    if (sep == '}') break;
                    if (sep != ',') throw new PipeJsonException("Expected ',' or '}' in JSON object.");
                }
                return dict;
            }

            private List<object> ParseArrayInternal(int depth)
            {
                _pos++; // '['
                var list = new List<object>();
                SkipWhitespace();
                if (_pos < _s.Length && _s[_pos] == ']')
                {
                    _pos++;
                    return list;
                }
                while (true)
                {
                    list.Add(ParseValue(depth));
                    SkipWhitespace();
                    if (_pos >= _s.Length) throw new PipeJsonException("Unterminated JSON array.");
                    char sep = _s[_pos++];
                    if (sep == ']') break;
                    if (sep != ',') throw new PipeJsonException("Expected ',' or ']' in JSON array.");
                }
                return list;
            }

            private string ParseString()
            {
                if (_s[_pos] != '"') throw new PipeJsonException("Expected string quote.");
                _pos++;
                var sb = new StringBuilder();
                while (_pos < _s.Length)
                {
                    char c = _s[_pos++];
                    if (c == '"') return sb.ToString();
                    if (c < 0x20) throw new PipeJsonException("Unescaped control character in JSON string.");
                    if (c == '\\')
                    {
                        if (_pos >= _s.Length) throw new PipeJsonException("Incomplete escape sequence.");
                        char esc = _s[_pos++];
                        switch (esc)
                        {
                            case '"': sb.Append('"'); break;
                            case '\\': sb.Append('\\'); break;
                            case '/': sb.Append('/'); break;
                            case 'b': sb.Append('\b'); break;
                            case 'f': sb.Append('\f'); break;
                            case 'n': sb.Append('\n'); break;
                            case 'r': sb.Append('\r'); break;
                            case 't': sb.Append('\t'); break;
                            case 'u':
                                if (_pos + 4 > _s.Length) throw new PipeJsonException("Incomplete unicode escape.");
                                string hex = _s.Substring(_pos, 4);
                                int codePoint;
                                if (!int.TryParse(hex, NumberStyles.HexNumber, CultureInfo.InvariantCulture, out codePoint))
                                {
                                    throw new PipeJsonException("Invalid unicode escape.");
                                }
                                _pos += 4;
                                sb.Append((char)codePoint);
                                break;
                            default:
                                throw new PipeJsonException("Invalid JSON escape sequence.");
                        }
                    }
                    else
                    {
                        sb.Append(c);
                    }
                }
                throw new PipeJsonException("Unterminated JSON string.");
            }

            private object ParseNumber()
            {
                int start = _pos;
                bool isFloat = false;
                if (_s[_pos] == '-') _pos++;
                if (_pos >= _s.Length) throw new PipeJsonException("Invalid JSON number.");
                if (_s[_pos] == '0')
                {
                    _pos++;
                }
                else if (_s[_pos] >= '1' && _s[_pos] <= '9')
                {
                    while (_pos < _s.Length && _s[_pos] >= '0' && _s[_pos] <= '9') _pos++;
                }
                else
                {
                    throw new PipeJsonException("Invalid JSON number.");
                }
                if (_pos < _s.Length && _s[_pos] == '.')
                {
                    isFloat = true;
                    _pos++;
                    if (_pos >= _s.Length || _s[_pos] < '0' || _s[_pos] > '9')
                    {
                        throw new PipeJsonException("Invalid JSON fraction.");
                    }
                    while (_pos < _s.Length && _s[_pos] >= '0' && _s[_pos] <= '9') _pos++;
                }
                if (_pos < _s.Length && (_s[_pos] == 'e' || _s[_pos] == 'E'))
                {
                    isFloat = true;
                    _pos++;
                    if (_pos < _s.Length && (_s[_pos] == '+' || _s[_pos] == '-')) _pos++;
                    if (_pos >= _s.Length || _s[_pos] < '0' || _s[_pos] > '9')
                    {
                        throw new PipeJsonException("Invalid JSON exponent.");
                    }
                    while (_pos < _s.Length && _s[_pos] >= '0' && _s[_pos] <= '9') _pos++;
                }
                string raw = _s.Substring(start, _pos - start);
                if (!isFloat)
                {
                    long l;
                    if (long.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out l))
                    {
                        return l;
                    }
                }
                double d;
                if (double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out d))
                {
                    return d;
                }
                throw new PipeJsonException("Numeric overflow in JSON.");
            }

            private void ExpectLiteral(string literal)
            {
                if (_pos + literal.Length > _s.Length ||
                    string.CompareOrdinal(_s, _pos, literal, 0, literal.Length) != 0)
                {
                    throw new PipeJsonException("Invalid JSON literal.");
                }
                _pos += literal.Length;
            }

            private void SkipWhitespace()
            {
                while (_pos < _s.Length)
                {
                    char c = _s[_pos];
                    if (c == ' ' || c == '\t' || c == '\r' || c == '\n')
                    {
                        _pos++;
                    }
                    else
                    {
                        break;
                    }
                }
            }
        }
    }
}
