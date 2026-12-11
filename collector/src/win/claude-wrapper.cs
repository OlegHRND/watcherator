// Watcherator launcher for Claude Code in VS Code on Windows (setting claudeCode.claudeProcessWrapper).
// Called as: claude-wrapper.exe <bundledClaudePath> <args...>
// It runs Claude (or the user's previous wrapper, named in claude-wrapper.next) unchanged: stdin and
// stderr are inherited, stdout bytes are forwarded as they arrive. Each rate_limit_event line of the
// output is also appended to claude-events.jsonl next to this exe. Capture code never breaks Claude.
// Only the started program is put in a kill-on-close job: if this launcher dies, Claude dies with it, but
// what Claude starts (apps, dev servers) silently leaves the job and lives on, as without the launcher.
// Compiled at install time with the .NET Framework 4 csc.exe (C# 5: no newer syntax here).
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Text;
using System.Threading;

static class ClaudeWrapper
{
    const int MaxLine = 1024 * 1024;
    const uint JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK = 0x1000;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const int JobObjectExtendedLimitInformation = 9;

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll")]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);

    [DllImport("kernel32.dll")]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    static IntPtr job = IntPtr.Zero; // never closed: the OS closes it when this process ends, killing the child

    static string eventsPath;
    static readonly MemoryStream line = new MemoryStream();
    static bool overLong;
    static string lastKey;
    static readonly byte[] Mark = Encoding.ASCII.GetBytes("\"type\":\"rate_limit_event\"");

    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        eventsPath = Path.Combine(dir, "claude-events.jsonl");

        // the previous wrapper, unless it is this launcher again or we already run inside our own chain
        string next = "";
        if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("WATCHERATOR_WRAPPED")))
        {
            next = ReadFirstLine(Path.Combine(dir, "claude-wrapper.next"));
            if (next.Length > 0 && IsSelf(next)) next = "";
        }
        string program;
        List<string> rest = new List<string>(args);
        if (next.Length > 0)
        {
            program = next;
        }
        else
        {
            if (args.Length == 0)
            {
                Console.Error.WriteLine("claude-wrapper: no program to run");
                return 1;
            }
            program = args[0];
            rest.RemoveAt(0);
        }

        ProcessStartInfo psi = new ProcessStartInfo(program, JoinArguments(rest));
        psi.UseShellExecute = false;
        psi.RedirectStandardOutput = true;
        psi.EnvironmentVariables["WATCHERATOR_WRAPPED"] = "1";
        Process child;
        try
        {
            child = Process.Start(psi);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("claude-wrapper: could not start " + program + ": " + e.Message);
            return 1;
        }
        PutInKillOnCloseJob(child);

        Thread pump = new Thread(delegate () { Pump(child.StandardOutput.BaseStream); });
        pump.IsBackground = true;
        pump.Start();
        child.WaitForExit();
        // a grandchild may still hold the pipe open: give the last bytes a moment, then stop
        pump.Join(2000);
        return child.ExitCode;
    }

    static void PutInKillOnCloseJob(Process child)
    {
        try
        {
            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return;
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            // silent breakaway: processes the child starts are not in this job
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
            int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)size))
                {
                    AssignProcessToJobObject(job, child.Handle);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }
        catch
        {
            // without the job Claude still runs; only the cleanup when the launcher is killed is lost
        }
    }

    static bool IsSelf(string file)
    {
        try
        {
            string self = Path.GetFullPath(System.Reflection.Assembly.GetEntryAssembly().Location);
            return string.Equals(Path.GetFullPath(file), self, StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    static string ReadFirstLine(string file)
    {
        try
        {
            if (!File.Exists(file)) return "";
            using (StreamReader r = new StreamReader(file, new UTF8Encoding(false)))
            {
                string first = r.ReadLine();
                return first == null ? "" : first.Trim();
            }
        }
        catch
        {
            return "";
        }
    }

    // Quoting that the MSVCRT / CommandLineToArgvW parser turns back into the same arguments.
    static string JoinArguments(List<string> args)
    {
        StringBuilder sb = new StringBuilder();
        foreach (string a in args)
        {
            if (sb.Length > 0) sb.Append(' ');
            if (a.Length > 0 && a.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0)
            {
                sb.Append(a);
                continue;
            }
            sb.Append('"');
            int backslashes = 0;
            foreach (char c in a)
            {
                if (c == '\\')
                {
                    backslashes++;
                    continue;
                }
                if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                }
                else
                {
                    sb.Append('\\', backslashes);
                }
                backslashes = 0;
                sb.Append(c);
            }
            sb.Append('\\', backslashes * 2);
            sb.Append('"');
        }
        return sb.ToString();
    }

    static void Pump(Stream source)
    {
        Stream output = Console.OpenStandardOutput();
        bool outputOk = true;
        byte[] buffer = new byte[65536];
        while (true)
        {
            int n;
            try
            {
                n = source.Read(buffer, 0, buffer.Length);
            }
            catch
            {
                return;
            }
            if (n <= 0) return;
            if (outputOk)
            {
                try
                {
                    output.Write(buffer, 0, n);
                    output.Flush();
                }
                catch
                {
                    outputOk = false; // the reader is gone; keep draining so Claude is not blocked
                }
            }
            Scan(buffer, n);
        }
    }

    static void Scan(byte[] buffer, int count)
    {
        try
        {
            int start = 0;
            while (true)
            {
                int nl = Array.IndexOf(buffer, (byte)10, start, count - start);
                int end = nl < 0 ? count : nl;
                if (!overLong && end > start)
                {
                    if (line.Length + (end - start) > MaxLine)
                    {
                        overLong = true;
                        line.SetLength(0);
                    }
                    else
                    {
                        line.Write(buffer, start, end - start);
                    }
                }
                if (nl < 0) return;
                if (!overLong && line.Length > 0) Check(line.GetBuffer(), (int)line.Length);
                line.SetLength(0);
                overLong = false;
                start = nl + 1;
            }
        }
        catch
        {
            line.SetLength(0);
            overLong = false;
        }
    }

    static int IndexOf(byte[] hay, int length, byte[] needle, int from)
    {
        for (int i = from; i <= length - needle.Length; i++)
        {
            int j = 0;
            while (j < needle.Length && hay[i + j] == needle[j]) j++;
            if (j == needle.Length) return i;
        }
        return -1;
    }

    static void Check(byte[] buf, int len)
    {
        try
        {
            if (len > 0 && buf[len - 1] == 13) len--;
            if (IndexOf(buf, len, Mark, 0) < 0) return;
            string text = Encoding.UTF8.GetString(buf, 0, len);
            int a = text.IndexOf("\"unifiedWindows\"", StringComparison.Ordinal);
            int b = a < 0 ? -1 : text.IndexOf("\"uuid\"", a, StringComparison.Ordinal);
            string key = b < 0 ? text : text.Substring(a, b - a);
            if (key == lastKey) return;
            long ms = (DateTime.UtcNow.Ticks - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).Ticks) / 10000;
            byte[] head = Encoding.ASCII.GetBytes("{\"ts\":" + ms + ",\"event\":");
            byte[] record = new byte[head.Length + len + 2];
            Buffer.BlockCopy(head, 0, record, 0, head.Length);
            Buffer.BlockCopy(buf, 0, record, head.Length, len);
            record[record.Length - 2] = (byte)'}';
            record[record.Length - 1] = (byte)'\n';
            // append-only access (no write access): Windows puts each write at the current end of the file in
            // one step, so launchers of parallel chats never overwrite each other's lines. Buffer size 1 = one
            // WriteFile per record.
            using (FileStream fs = new FileStream(eventsPath, FileMode.Append, FileSystemRights.AppendData, FileShare.ReadWrite | FileShare.Delete, 1, FileOptions.None))
            {
                fs.Write(record, 0, record.Length);
            }
            lastKey = key;
        }
        catch
        {
            // the capture is best effort
        }
    }
}
