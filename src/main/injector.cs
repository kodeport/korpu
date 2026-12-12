// Körpü input injector. Compiled at runtime by Windows PowerShell (Add-Type) so no unsigned native
// binary ships with the app. Reads one ASCII command per line from stdin and calls SendInput.
//   M x y        absolute move to physical screen pixel (x,y)
//   R dx dy      relative move (game mode)
//   B b d        mouse button b (0 left, 1 middle, 2 right, 3 back, 4 forward), d = 1 down / 0 up
//   W d | H d    vertical / horizontal wheel delta (120 = one notch)
//   K scan e d   key by scan code (e = extended 0/1)
//   V vk d       key by virtual-key code
//   U            release everything currently held
//   P id         ping -> "P id x,y"
//   Q            quit
// Events written to stdout:
//   READY size vx,vy,vw,vh session
//   D name       input desktop changed: Default, or Secure (UAC prompt / lock screen: not readable here)
//   E 0|1        the foreground window belongs to an elevated (administrator) process
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class KorpuInjector
{
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }

    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    [StructLayout(LayoutKind.Sequential)]
    struct POINT { public int X; public int Y; }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError = true)] internal static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError = true)] internal static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder info, int len, out int needed);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr t, int cls, out int info, int len, out int ret);

    const uint MOVE = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
    const uint MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040, XDOWN = 0x0080, XUP = 0x0100, WHEEL = 0x0800, HWHEEL = 0x1000;
    const uint VIRTUALDESK = 0x4000, ABSOLUTE = 0x8000;
    const uint KEY_EXTENDED = 0x0001, KEY_UP = 0x0002, KEY_SCANCODE = 0x0008;

    static readonly IntPtr Tag = new IntPtr(0x4B525055); // marks our injected events
    static readonly int Size = Marshal.SizeOf(typeof(INPUT));
    static readonly HashSet<int> keysDown = new HashSet<int>();
    static readonly HashSet<int> buttonsDown = new HashSet<int>();
    static readonly INPUT[] one = new INPUT[1];

    static readonly object outLock = new object();
    static StreamWriter output;
    static void Emit(string s) { lock (outLock) { try { output.WriteLine(s); } catch { } } }

    public static void DpiAware()
    {
        try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
        catch { try { SetProcessDPIAware(); } catch { } }
    }

    public static void Run()
    {
        DpiAware();
        var reader = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII, false, 1 << 16);
        output = new StreamWriter(Console.OpenStandardOutput(), Encoding.ASCII);
        output.AutoFlush = true;
        Emit("READY " + Size + " " + VirtualRect() + " " + Process.GetCurrentProcess().SessionId);
        var watch = new Thread(Watch);
        watch.IsBackground = true;
        watch.Start();

        string line;
        while ((line = reader.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            try
            {
                if (line[0] == 'P') { Emit("P " + (line.Length > 2 ? line.Substring(2) : "") + " " + CursorText()); continue; }
                if (!Handle(line)) break;
            }
            catch (Exception e) { Emit("ERR " + e.Message.Replace('\r', ' ').Replace('\n', ' ')); }
        }
        ReleaseAll();
    }

    /** Executes one input command. Returns false for Q. */
    public static bool Handle(string line)
    {
        string[] a = line.Split(' ');
        switch (a[0])
        {
            case "M": MoveAbs(int.Parse(a[1]), int.Parse(a[2])); break;
            case "R": Mouse(int.Parse(a[1]), int.Parse(a[2]), 0, MOVE); break;
            case "B": Button(int.Parse(a[1]), a[2] == "1"); break;
            case "W": Mouse(0, 0, unchecked((uint)int.Parse(a[1])), WHEEL); break;
            case "H": Mouse(0, 0, unchecked((uint)int.Parse(a[1])), HWHEEL); break;
            case "K": Key(0, (ushort)int.Parse(a[1]), a[2] == "1", a[3] == "1"); break;
            case "V": Key((ushort)int.Parse(a[1]), 0, a.Length > 3 && a[3] == "1", a[2] == "1"); break;
            case "U": ReleaseAll(); break;
            case "Q": return false;
        }
        return true;
    }

    // Watches for the secure desktop (UAC prompt, lock screen) and for elevated foreground windows:
    // a normal process can neither see nor control those, so the viewer is told why.
    static void Watch()
    {
        string lastDesk = null;
        int lastElev = -1;
        uint self = (uint)Process.GetCurrentProcess().Id;
        for (;;)
        {
            try
            {
                string d = InputDesktopName();
                if (d == null) d = "Secure";
                if (d != lastDesk) { lastDesk = d; Emit("D " + d); }
                int e = d == "Default" ? ForegroundElevated(self) : 0;
                if (e >= 0 && e != lastElev) { lastElev = e; Emit("E " + e); }
            }
            catch { }
            Thread.Sleep(300);
        }
    }

    /** Name of the desktop that receives input, or null when it cannot be opened (secure desktop). */
    public static string InputDesktopName()
    {
        IntPtr h = OpenInputDesktop(0, false, 0x0001 /* DESKTOP_READOBJECTS */);
        if (h == IntPtr.Zero) return null;
        try
        {
            var sb = new StringBuilder(256);
            int needed;
            return GetUserObjectInformation(h, 2 /* UOI_NAME */, sb, sb.Capacity * 2, out needed) ? sb.ToString() : null;
        }
        finally { CloseDesktop(h); }
    }

    /** 1 = elevated, 0 = not, -1 = unknown. */
    static int ForegroundElevated(uint self)
    {
        IntPtr w = GetForegroundWindow();
        if (w == IntPtr.Zero) return 0;
        uint pid;
        GetWindowThreadProcessId(w, out pid);
        if (pid == 0 || pid == self) return 0;
        IntPtr p = OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
        if (p == IntPtr.Zero) return -1;
        try
        {
            IntPtr t;
            if (!OpenProcessToken(p, 0x0008 /* TOKEN_QUERY */, out t)) return -1;
            try
            {
                int elevated, ret;
                return GetTokenInformation(t, 20 /* TokenElevation */, out elevated, 4, out ret) ? (elevated != 0 ? 1 : 0) : -1;
            }
            finally { CloseHandle(t); }
        }
        finally { CloseHandle(p); }
    }

    public static string VirtualRect()
    {
        return GetSystemMetrics(76) + "," + GetSystemMetrics(77) + "," + GetSystemMetrics(78) + "," + GetSystemMetrics(79);
    }

    public static string CursorText()
    {
        POINT p;
        return GetCursorPos(out p) ? (p.X + "," + p.Y) : "?";
    }

    static void MoveAbs(int x, int y)
    {
        int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
        if (vw <= 1 || vh <= 1) return;
        // ceil(p * 65536 / size) lands exactly on pixel p after Windows' floor(n * size / 65536).
        long nx = ((long)(x - vx) * 65536 + vw - 1) / vw;
        long ny = ((long)(y - vy) * 65536 + vh - 1) / vh;
        if (nx < 0) nx = 0; if (nx > 65535) nx = 65535;
        if (ny < 0) ny = 0; if (ny > 65535) ny = 65535;
        Mouse((int)nx, (int)ny, 0, MOVE | ABSOLUTE | VIRTUALDESK);
    }

    static void Mouse(int dx, int dy, uint data, uint flags)
    {
        one[0].type = 0;
        one[0].u.ki = default(KEYBDINPUT);
        one[0].u.mi.dx = dx;
        one[0].u.mi.dy = dy;
        one[0].u.mi.mouseData = data;
        one[0].u.mi.dwFlags = flags;
        one[0].u.mi.time = 0;
        one[0].u.mi.dwExtraInfo = Tag;
        SendInput(1, one, Size);
    }

    static void Button(int b, bool down)
    {
        uint flag, data = 0;
        switch (b)
        {
            case 0: flag = down ? LEFTDOWN : LEFTUP; break;
            case 1: flag = down ? MIDDLEDOWN : MIDDLEUP; break;
            case 2: flag = down ? RIGHTDOWN : RIGHTUP; break;
            case 3: flag = down ? XDOWN : XUP; data = 1; break;
            case 4: flag = down ? XDOWN : XUP; data = 2; break;
            default: return;
        }
        if (down) buttonsDown.Add(b); else buttonsDown.Remove(b);
        Mouse(0, 0, data, flag);
    }

    static void Key(ushort vk, ushort scan, bool extended, bool down)
    {
        uint flags = down ? 0u : KEY_UP;
        if (scan != 0) flags |= KEY_SCANCODE;
        if (extended) flags |= KEY_EXTENDED;
        int id = scan != 0 ? ((extended ? 0x100 : 0) | scan) : (0x10000 | vk);
        if (down) keysDown.Add(id); else keysDown.Remove(id);
        one[0].type = 1;
        one[0].u.mi = default(MOUSEINPUT);
        one[0].u.ki.wVk = vk;
        one[0].u.ki.wScan = scan;
        one[0].u.ki.dwFlags = flags;
        one[0].u.ki.time = 0;
        one[0].u.ki.dwExtraInfo = Tag;
        SendInput(1, one, Size);
    }

    public static void ReleaseAll()
    {
        foreach (int id in new List<int>(keysDown))
        {
            if ((id & 0x10000) != 0) Key((ushort)(id & 0xFFFF), 0, false, false);
            else Key(0, (ushort)(id & 0xFF), (id & 0x100) != 0, false);
        }
        foreach (int b in new List<int>(buttonsDown)) Button(b, false);
        keysDown.Clear();
        buttonsDown.Clear();
    }
}
