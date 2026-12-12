// Körpü system agent ("Tam rejim"). Compiled at runtime by Windows PowerShell (Add-Type) together with
// injector.cs, from C:\Program Files\Korpu Agent (writable by administrators only).
//
//  Supervisor  SYSTEM, session 0 (scheduled task at startup). Keeps one Agent running in the active
//              console session, on winsta0\default, as SYSTEM; restarts it on logon/logoff/user switch.
//  Agent       SYSTEM inside the user's session. Follows the input desktop (Default, Winlogon = UAC
//              prompt or lock screen) and serves the logged-on user's Körpü over a named pipe:
//                in:  the injector's input commands (M R B W H K V U), P id, C x y w h (capture rect),
//                     S mode (capture 0 off / 1 only on the secure desktop / 2 always), Q
//                out: READY agent <ver> <vrect> <session>, D <desktop>, F <w> <h> <base64 jpeg>, P id x,y
//              Input sent by SYSTEM also reaches elevated (administrator) windows.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32;

public static class KorpuAgent
{
    public const string Version = "1";

    // ---- native -------------------------------------------------------------------------------------
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
    [StructLayout(LayoutKind.Sequential)]
    struct LUID { public uint Low; public int High; }
    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_PRIVILEGES { public int Count; public LUID Luid; public int Attributes; }
    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct CURSORINFO { public int cbSize, flags; public IntPtr hCursor; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)]
    struct ICONINFO { public bool fIcon; public int xHotspot, yHotspot; public IntPtr hbmMask, hbmColor; }

    [DllImport("kernel32.dll")] static extern uint WTSGetActiveConsoleSessionId();
    [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQueryUserToken(uint session, out IntPtr token);
    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WTSQuerySessionInformation(IntPtr server, uint session, int cls, out IntPtr buf, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool QueryFullProcessImageName(IntPtr p, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(uint pid, out uint session);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint pid);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attrs, int level, int type, out IntPtr dup);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool SetTokenInformation(IntPtr t, int cls, ref uint info, int len);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool LookupPrivilegeValue(string sys, string name, out LUID luid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr t, bool disableAll, ref TOKEN_PRIVILEGES p, int len, IntPtr prev, IntPtr ret);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit,
        uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SetThreadDesktop(IntPtr desk);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr w);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr w, IntPtr dc);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr icon, out ICONINFO ii);
    [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int w, int h);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);

    const uint WAIT_TIMEOUT = 0x102;
    const uint GENERIC_ALL = 0x10000000;

    // ---- logging (next to the scripts, in the admin-only folder) -------------------------------------
    static string logFile;
    static readonly object logLock = new object();
    public static void Log(string s)
    {
        if (logFile == null) return;
        lock (logLock)
        {
            try
            {
                var fi = new FileInfo(logFile);
                if (fi.Exists && fi.Length > 512 * 1024) { File.Delete(logFile + ".old"); File.Move(logFile, logFile + ".old"); }
                File.AppendAllText(logFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " [" + Process.GetCurrentProcess().Id + "] " + s + "\r\n");
            }
            catch { }
        }
    }

    // ================================================================================================
    // Supervisor
    public static void Supervisor(string dir, string agentCommandLine)
    {
        logFile = Path.Combine(dir, "agent.log");
        Log("supervisor " + Version + " started");
        foreach (string p in new[] { "SeTcbPrivilege", "SeAssignPrimaryTokenPrivilege", "SeIncreaseQuotaPrivilege" }) EnablePrivilege(p);
        IntPtr child = IntPtr.Zero;
        uint childSession = 0xFFFFFFFF;
        string childUser = null;
        int quickFails = 0;
        DateTime started = DateTime.MinValue, notBefore = DateTime.MinValue;
        for (;;)
        {
            try
            {
                uint session = WTSGetActiveConsoleSessionId();
                string user = session == 0xFFFFFFFF ? null : SessionUser(session);
                bool alive = child != IntPtr.Zero && WaitForSingleObject(child, 0) == WAIT_TIMEOUT;
                if (child != IntPtr.Zero && !alive)
                {
                    CloseHandle(child);
                    child = IntPtr.Zero;
                    quickFails = (DateTime.UtcNow - started).TotalSeconds < 30 ? quickFails + 1 : 0;
                    int wait = Math.Min(60, 2 << Math.Min(quickFails, 5));
                    notBefore = DateTime.UtcNow.AddSeconds(quickFails > 0 ? wait : 1);
                    Log("agent exited; restart in " + (quickFails > 0 ? wait : 1) + " s");
                }
                if (alive && (session != childSession || user != childUser))
                {
                    Log("session/user changed (" + childSession + "/" + childUser + " -> " + session + "/" + user + "), restarting agent");
                    TerminateProcess(child, 0);
                    CloseHandle(child);
                    child = IntPtr.Zero;
                    alive = false;
                    notBefore = DateTime.MinValue;
                }
                if (!alive && session != 0xFFFFFFFF && session != 0 && DateTime.UtcNow >= notBefore)
                {
                    child = Launch(session, agentCommandLine);
                    childSession = session;
                    childUser = user;
                    started = DateTime.UtcNow;
                    if (child == IntPtr.Zero) notBefore = DateTime.UtcNow.AddSeconds(10);
                }
            }
            catch (Exception e) { Log("supervisor: " + e.Message); }
            Thread.Sleep(1500);
        }
    }

    static string SessionUser(uint session)
    {
        IntPtr buf; int bytes;
        if (!WTSQuerySessionInformation(IntPtr.Zero, session, 5 /* WTSUserName */, out buf, out bytes)) return "";
        try { return Marshal.PtrToStringUni(buf) ?? ""; } finally { WTSFreeMemory(buf); }
    }

    static void EnablePrivilege(string name)
    {
        IntPtr t;
        if (!OpenProcessToken(GetCurrentProcess(), 0x0020 | 0x0008, out t)) return;
        try
        {
            var tp = new TOKEN_PRIVILEGES { Count = 1, Attributes = 2 };
            if (LookupPrivilegeValue(null, name, out tp.Luid)) AdjustTokenPrivileges(t, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
        }
        finally { CloseHandle(t); }
    }

    static IntPtr Launch(uint session, string cmd)
    {
        IntPtr self = IntPtr.Zero, dup = IntPtr.Zero;
        try
        {
            if (!OpenProcessToken(GetCurrentProcess(), 0xF01FF /* TOKEN_ALL_ACCESS */, out self)) { Log("OpenProcessToken " + Marshal.GetLastWin32Error()); return IntPtr.Zero; }
            if (!DuplicateTokenEx(self, 0x02000000 /* MAXIMUM_ALLOWED */, IntPtr.Zero, 2, 1 /* primary */, out dup)) { Log("DuplicateTokenEx " + Marshal.GetLastWin32Error()); return IntPtr.Zero; }
            if (!SetTokenInformation(dup, 12 /* TokenSessionId */, ref session, 4)) { Log("SetTokenInformation " + Marshal.GetLastWin32Error()); return IntPtr.Zero; }
            var si = new STARTUPINFO();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            si.lpDesktop = "winsta0\\default";
            si.dwFlags = 1; // STARTF_USESHOWWINDOW
            si.wShowWindow = 0;
            PROCESS_INFORMATION pi;
            if (!CreateProcessAsUser(dup, null, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, false, 0x08000000 /* CREATE_NO_WINDOW */,
                IntPtr.Zero, null, ref si, out pi)) { Log("CreateProcessAsUser " + Marshal.GetLastWin32Error()); return IntPtr.Zero; }
            CloseHandle(pi.hThread);
            Log("agent started: pid " + pi.dwProcessId + ", session " + session);
            return pi.hProcess;
        }
        finally
        {
            if (dup != IntPtr.Zero) CloseHandle(dup);
            if (self != IntPtr.Zero) CloseHandle(self);
        }
    }

    // ================================================================================================
    // Agent
    static int session;
    static volatile string desktop = "Default";
    static volatile int desktopGen;
    static volatile bool connected;
    static volatile int capMode = 1;
    static int capX, capY, capW, capH;
    static readonly object capLock = new object();
    static StreamWriter pipeOut;
    static readonly object outLock = new object();

    static void Emit(string s)
    {
        lock (outLock)
        {
            if (!connected || pipeOut == null) return;
            try { pipeOut.Write(s); pipeOut.Write('\n'); pipeOut.Flush(); } catch { }
        }
    }

    public static void Agent(string dir)
    {
        logFile = Path.Combine(dir, "agent.log");
        KorpuInjector.DpiAware();
        EnablePrivilege("SeTcbPrivilege");
        session = Process.GetCurrentProcess().SessionId;
        Log("agent " + Version + " started in session " + session);
        Start(WatchDesktop);
        Start(CaptureLoop);
        var serve = Start(Serve);
        serve.Join();
    }

    static Thread Start(ThreadStart fn)
    {
        var t = new Thread(fn);
        t.IsBackground = true;
        t.Start();
        return t;
    }

    // Test mode: runs as the calling user (no extra rights) with an explicit trusted client.
    static string testUser, testClient;
    public static void AgentTest(string dir, string trustedClient)
    {
        testUser = WindowsIdentity.GetCurrent().User.Value;
        testClient = trustedClient;
        Agent(dir);
    }

    static string UserSid()
    {
        if (testUser != null) return testUser;
        IntPtr t;
        if (!WTSQueryUserToken((uint)session, out t)) return null;
        try { using (var id = new WindowsIdentity(t)) return id.User.Value; }
        finally { CloseHandle(t); }
    }

    static void Serve()
    {
        string user;
        while ((user = UserSid()) == null) Thread.Sleep(2000);
        var sec = new PipeSecurity();
        sec.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        sec.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(user), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        NamedPipeServerStream pipe;
        try
        {
            // Asynchronous (overlapped) handle: otherwise a pending read blocks every write (frames, events).
            pipe = new NamedPipeServerStream("korpu-agent-" + session, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 1 << 16, 1 << 20, sec);
        }
        catch (Exception e) { Log("pipe create failed: " + e.Message); Thread.Sleep(5000); return; }
        Log("pipe ready for " + user);
        for (;;)
        {
            try
            {
                pipe.WaitForConnection();
                string why = CheckClient(pipe);
                if (why != null) { Log("client refused: " + why); pipe.Disconnect(); continue; }
                Talk(pipe);
            }
            catch (Exception e) { Log("serve: " + e.Message); }
            lock (outLock) { connected = false; pipeOut = null; }
            try { SyncInputDesktop(); KorpuInjector.ReleaseAll(); } catch { }
            try { if (pipe.IsConnected) pipe.Disconnect(); } catch { }
            Log("client disconnected");
        }
    }

    /** null if the client is the Körpü app this agent was installed for, in this session. */
    static string CheckClient(NamedPipeServerStream pipe)
    {
        uint pid;
        if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle.DangerousGetHandle(), out pid)) return "no pid";
        uint s;
        if (!ProcessIdToSessionId(pid, out s) || s != (uint)session) return "other session";
        string img = ImagePath(pid);
        string trusted = testClient;
        if (trusted == null) try { using (var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Korpu")) if (k != null) trusted = k.GetValue("ClientPath") as string; } catch { }
        if (string.IsNullOrEmpty(trusted) || img == null) return "unknown client";
        if (!string.Equals(Path.GetFullPath(img), Path.GetFullPath(trusted), StringComparison.OrdinalIgnoreCase)) return "untrusted client " + img;
        return null;
    }

    static string ImagePath(uint pid)
    {
        IntPtr p = OpenProcess(0x1000, false, pid);
        if (p == IntPtr.Zero) return null;
        try
        {
            var sb = new StringBuilder(1024);
            int n = sb.Capacity;
            return QueryFullProcessImageName(p, 0, sb, ref n) ? sb.ToString(0, n) : null;
        }
        finally { CloseHandle(p); }
    }

    static void Talk(NamedPipeServerStream pipe)
    {
        var reader = new StreamReader(pipe, Encoding.ASCII, false, 1 << 16);
        lock (outLock) { pipeOut = new StreamWriter(pipe, new UTF8Encoding(false), 1 << 16); connected = true; }
        capMode = 1;
        lock (capLock) { capW = 0; capH = 0; }
        Emit("READY agent " + Version + " " + KorpuInjector.VirtualRect() + " " + session);
        Emit("D " + desktop);
        Log("client connected");
        string line;
        while ((line = reader.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            try
            {
                string[] a = line.Split(' ');
                switch (a[0])
                {
                    case "P": Emit("P " + (a.Length > 1 ? a[1] : "") + " " + KorpuInjector.CursorText()); break;
                    case "C":
                        lock (capLock) { capX = int.Parse(a[1]); capY = int.Parse(a[2]); capW = int.Parse(a[3]); capH = int.Parse(a[4]); }
                        break;
                    case "S": capMode = int.Parse(a[1]); break;
                    case "Q": return;
                    default:
                        SyncInputDesktop();
                        KorpuInjector.Handle(line);
                        break;
                }
            }
            catch (Exception e) { Log("cmd '" + line + "': " + e.Message); }
        }
    }

    // ---- desktop tracking ---------------------------------------------------------------------------
    static IntPtr inputDesk = IntPtr.Zero;
    static int inputGen = -1;

    /** Moves the calling (window-less) thread onto the desktop that currently receives input. */
    static void SyncInputDesktop()
    {
        if (inputGen == desktopGen && inputDesk != IntPtr.Zero) return;
        IntPtr h = KorpuInjector.OpenInputDesktop(0, false, GENERIC_ALL);
        if (h == IntPtr.Zero) return;
        if (SetThreadDesktop(h))
        {
            if (inputDesk != IntPtr.Zero) KorpuInjector.CloseDesktop(inputDesk);
            inputDesk = h;
            inputGen = desktopGen;
        }
        else KorpuInjector.CloseDesktop(h);
    }

    static void WatchDesktop()
    {
        for (;;)
        {
            try
            {
                string d = KorpuInjector.InputDesktopName();
                if (d != null && d != desktop)
                {
                    desktop = d;
                    desktopGen++;
                    Log("input desktop: " + d);
                    Emit("D " + d);
                }
            }
            catch { }
            Thread.Sleep(150);
        }
    }

    // ---- secure-desktop capture ---------------------------------------------------------------------
    static ImageCodecInfo jpeg;
    static EncoderParameters jpegParams;

    static void CaptureLoop()
    {
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.FormatID == ImageFormat.Jpeg.Guid) jpeg = c;
        jpegParams = new EncoderParameters(1);
        jpegParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 72L);
        IntPtr desk = IntPtr.Zero;
        int gen = -1;
        uint lastHash = 0;
        int lastSent = 0, sent = 0;
        bool active = false;
        for (;;)
        {
            bool want = connected && (capMode == 2 || (capMode == 1 && desktop != "Default"));
            if (want != active)
            {
                active = want;
                Log(want ? "capture on (" + desktop + ")" : "capture off, " + sent + " frames");
                sent = 0;
            }
            if (!want) { lastHash = 0; Thread.Sleep(80); continue; }
            int t0 = Environment.TickCount;
            try
            {
                if (gen != desktopGen)
                {
                    IntPtr h = KorpuInjector.OpenInputDesktop(0, false, GENERIC_ALL);
                    if (h != IntPtr.Zero && SetThreadDesktop(h))
                    {
                        if (desk != IntPtr.Zero) KorpuInjector.CloseDesktop(desk);
                        desk = h;
                        gen = desktopGen;
                    }
                    else if (h != IntPtr.Zero) KorpuInjector.CloseDesktop(h);
                }
                int w, h2;
                byte[] jpg = Grab(out w, out h2);
                if (Environment.GetEnvironmentVariable("KORPU_AGENT_TRACE") == "1") Log("grab " + (Environment.TickCount - t0) + " ms, " + (jpg == null ? -1 : jpg.Length) + " bytes");
                if (jpg != null)
                {
                    uint hash = 2166136261;
                    for (int i = 0; i < jpg.Length; i += 7) hash = (hash ^ jpg[i]) * 16777619;
                    hash ^= (uint)jpg.Length;
                    if (hash != lastHash || Environment.TickCount - lastSent > 1000)
                    {
                        lastHash = hash;
                        lastSent = Environment.TickCount;
                        sent++;
                        Emit("F " + w + " " + h2 + " " + Convert.ToBase64String(jpg));
                    }
                }
            }
            catch (Exception e) { Log("capture: " + e.Message); Thread.Sleep(400); }
            int dt = Environment.TickCount - t0;
            if (dt < 110) Thread.Sleep(110 - dt);
        }
    }

    static byte[] Grab(out int outW, out int outH)
    {
        int x, y, w, h;
        lock (capLock) { x = capX; y = capY; w = capW; h = capH; }
        if (w <= 0 || h <= 0) { x = GetSystemMetrics(76); y = GetSystemMetrics(77); w = GetSystemMetrics(78); h = GetSystemMetrics(79); }
        outW = w; outH = h;
        if (w <= 0 || h <= 0) return null;
        IntPtr sdc = GetDC(IntPtr.Zero);
        if (sdc == IntPtr.Zero) return null;
        IntPtr mdc = CreateCompatibleDC(sdc);
        IntPtr bmp = CreateCompatibleBitmap(sdc, w, h);
        IntPtr old = SelectObject(mdc, bmp);
        try
        {
            BitBlt(mdc, 0, 0, w, h, sdc, x, y, 0x00CC0020 | 0x40000000 /* SRCCOPY | CAPTUREBLT */);
            var ci = new CURSORINFO();
            ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
            if (GetCursorInfo(ref ci) && (ci.flags & 1) != 0)
            {
                ICONINFO ii;
                if (GetIconInfo(ci.hCursor, out ii))
                {
                    DrawIconEx(mdc, ci.pt.X - x - ii.xHotspot, ci.pt.Y - y - ii.yHotspot, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
                    if (ii.hbmMask != IntPtr.Zero) DeleteObject(ii.hbmMask);
                    if (ii.hbmColor != IntPtr.Zero) DeleteObject(ii.hbmColor);
                }
            }
            SelectObject(mdc, old);
            old = IntPtr.Zero;
            using (Bitmap full = Image.FromHbitmap(bmp))
            {
                double scale = Math.Min(1.0, Math.Min(1920.0 / w, 1200.0 / h));
                int tw = Math.Max(2, (int)Math.Round(w * scale)) & ~1, th = Math.Max(2, (int)Math.Round(h * scale)) & ~1;
                using (var ms = new MemoryStream())
                {
                    if (tw == w && th == h) full.Save(ms, jpeg, jpegParams);
                    else
                    {
                        using (var small = new Bitmap(tw, th, PixelFormat.Format24bppRgb))
                        using (var g = Graphics.FromImage(small))
                        {
                            g.InterpolationMode = InterpolationMode.HighQualityBilinear;
                            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                            g.DrawImage(full, 0, 0, tw, th);
                            small.Save(ms, jpeg, jpegParams);
                        }
                    }
                    outW = tw; outH = th;
                    return ms.ToArray();
                }
            }
        }
        finally
        {
            if (old != IntPtr.Zero) SelectObject(mdc, old);
            DeleteObject(bmp);
            DeleteDC(mdc);
            ReleaseDC(IntPtr.Zero, sdc);
        }
    }
}
