using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using MovieCatalog.Tray.Core;

namespace MovieCatalog.Tray
{
    internal static class TrayIconFactory
    {
        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        public static Icon CreateStatusIcon(ScmServiceState state, bool appReady)
        {
            using (var bmp = new Bitmap(32, 32))
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);

                // MovieCatalog dark slate rounded badge background
                using (var bgPath = CreateRoundedRect(new Rectangle(1, 1, 29, 29), 6))
                using (var bgBrush = new SolidBrush(Color.FromArgb(24, 28, 40)))
                using (var borderPen = new Pen(Color.FromArgb(91, 127, 255), 2f))
                {
                    g.FillPath(bgBrush, bgPath);
                    g.DrawPath(borderPen, bgPath);
                }

                // Stylized film/catalog 'M' or clapper emblem in crisp white
                using (var pen = new Pen(Color.White, 2.4f))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    g.DrawLines(pen, new[]
                    {
                        new Point(7, 21),
                        new Point(7, 10),
                        new Point(13, 16),
                        new Point(19, 10),
                        new Point(19, 21)
                    });
                }

                // Distinct status glyph in bottom-right corner (shape + color, never color alone)
                Color badgeColor;
                if (state == ScmServiceState.Running && appReady)
                {
                    badgeColor = Color.FromArgb(34, 197, 94);
                }
                else if (state == ScmServiceState.Running || state == ScmServiceState.StartPending || state == ScmServiceState.StopPending)
                {
                    badgeColor = Color.FromArgb(245, 158, 11);
                }
                else if (state == ScmServiceState.Error || state == ScmServiceState.NotInstalled)
                {
                    badgeColor = Color.FromArgb(239, 68, 68);
                }
                else
                {
                    badgeColor = Color.FromArgb(148, 163, 184);
                }

                var badgeRect = new Rectangle(17, 17, 13, 13);
                using (var bBrush = new SolidBrush(badgeColor))
                using (var bPen = new Pen(Color.FromArgb(15, 23, 42), 1.5f))
                {
                    g.FillEllipse(bBrush, badgeRect);
                    g.DrawEllipse(bPen, badgeRect);
                }

                if (state == ScmServiceState.Running && appReady)
                {
                    // Play triangle shape
                    using (var glyphBrush = new SolidBrush(Color.White))
                    {
                        g.FillPolygon(glyphBrush, new[]
                        {
                            new Point(22, 20),
                            new Point(22, 27),
                            new Point(27, 23)
                        });
                    }
                }
                else if (state == ScmServiceState.Stopped)
                {
                    // Stop square shape
                    using (var glyphBrush = new SolidBrush(Color.White))
                    {
                        g.FillRectangle(glyphBrush, 21, 21, 5, 5);
                    }
                }
                else if (state == ScmServiceState.Error || state == ScmServiceState.NotInstalled)
                {
                    // Exclamation bar
                    using (var glyphBrush = new SolidBrush(Color.White))
                    {
                        g.FillRectangle(glyphBrush, 23, 19, 2, 5);
                        g.FillRectangle(glyphBrush, 23, 25, 2, 2);
                    }
                }
                else
                {
                    // Pending/Starting horizontal bar
                    using (var glyphBrush = new SolidBrush(Color.White))
                    {
                        g.FillRectangle(glyphBrush, 20, 23, 7, 2);
                    }
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    using (Icon temp = Icon.FromHandle(hIcon))
                    {
                        return (Icon)temp.Clone();
                    }
                }
                finally
                {
                    DestroyIcon(hIcon);
                }
            }
        }

        private static GraphicsPath CreateRoundedRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            var path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }
    }
}
