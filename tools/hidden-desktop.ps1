# Starts a program on a separate, invisible Windows desktop, so a test can use a real window without showing it to anyone.
# The desktop disappears with the program. Used by tools/firefox.mjs.
param([string]$Exe, [string]$Arguments)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class Hidden {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Startup { public int size; public string r1, desktop, title; public int x, y, w, h, cx, cy, fill, flags; public short show, r2; public IntPtr r3, input, output, error; }
  [StructLayout(LayoutKind.Sequential)]
  struct Process { public IntPtr process, thread; public int processId, threadId; }

  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, string command, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref Startup s, out Process p);

  public static int Start(string exe, string args, string desktop) {
    if (CreateDesktopW(desktop, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero) == IntPtr.Zero) return -Marshal.GetLastWin32Error();
    var s = new Startup();
    s.size = Marshal.SizeOf(s);
    s.desktop = "WinSta0\\" + desktop;
    Process p;
    return CreateProcessW(null, "\"" + exe + "\" " + args, IntPtr.Zero, IntPtr.Zero, false, 0, IntPtr.Zero, null, ref s, out p) ? p.processId : -Marshal.GetLastWin32Error();
  }
}
'@

$id = [Hidden]::Start($Exe, $Arguments, 'zerogravity-test')
if ($id -lt 0) { [Console]::Error.WriteLine("Could not start on a hidden desktop: error $(-$id)"); exit 1 }
# This process holds the desktop open until the program has a window on it.
Start-Sleep 20
