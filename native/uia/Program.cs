// typing-insight-uia.exe — UIA helper (v2)
// .NET Framework 4.8, VS Roslyn csc, no NuGet.
// 协议: JSONL stdio UTF-8。方法: hello, watch.start, watch.stop, snapshot.request, diag.request, shutdown。
// 事件: focus.changed, password.changed, text.snapshot, health, fault。
// 文本候选链: TextPattern → 祖先 TextPattern → ValuePattern → LegacyIAccessible → 同 PID 子孙 Edit/Document → Win32 Edit/RichEdit(WM_GETTEXT)。
// 隐私: 密码框绝不读文本；diag 只输出结构/长度，不输出内容。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace TypingInsightUia
{
    public static class Program
    {
        const string ProtocolVersion = "1.0";
        const int MaxTextChars = 65536;
        const uint GCS_RESULTSTR = 0x0800;

        static readonly string InstanceId = Guid.NewGuid().ToString("N").Substring(0, 16);
        static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);

        static bool authed = false;
        static bool watching = false;
        static AutomationElement currentElement = null;
        static Candidate currentCandidate = null;
        static AutomationEventHandler textHandler = null;
        static System.Timers.Timer debounce = null;
        static Timer pollTimer = null;
        static string lastPollText = null;
        static long seq = 0;
        static long focusCount = 0;
        static long snapCount = 0;
        static string lastFocusClass = null;
        static string lastFocusType = null;
        static string lastFw = null;
        static int lastTextLen = -1;
        static Timer healthTimer;
        static bool EnvDebug = false;

        // ---- Win32 ----
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
        [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmod, WinEventDelegate proc, uint idProcess, uint idThread, uint flags);
        delegate void WinEventDelegate(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
        [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
        [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [StructLayout(LayoutKind.Sequential)] struct RECT { public int left; public int top; public int right; public int bottom; }
        [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
        [DllImport("user32.dll")] static extern bool GetMonitorInfoW(IntPtr h, ref MONITORINFO mi);
        [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
        [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
        [DllImport("wtsapi32.dll")] static extern bool WTSRegisterSessionNotification(IntPtr hWnd, uint dwFlags);
        [DllImport("wtsapi32.dll")] static extern bool WTSUnRegisterSessionNotification(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(uint ex, string cls, string name, uint style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
        [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr h, uint m, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] static extern bool GetMessageW(out MSG msg, IntPtr h, uint min, uint max);
        [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int pt_x; public int pt_y; }
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassExW(ref WNDCLASSEX wc);
        [DllImport("user32.dll")] static extern bool UnregisterClassW(string cls, IntPtr inst);
        delegate IntPtr WndProcDelegate(IntPtr h, uint m, IntPtr w, IntPtr l);
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct WNDCLASSEX { public uint cbSize; public uint style; public IntPtr lpfnWndProc; public int cbClsExtra; public int cbWndExtra; public IntPtr hInstance; public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground; public string lpszMenuName; public string lpszClassName; public IntPtr hIconSm; }
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("imm32.dll")] static extern IntPtr ImmGetContext(IntPtr hWnd);
        [DllImport("imm32.dll")] static extern int ImmGetCompositionStringW(IntPtr himc, uint dwIndex, IntPtr lpBuf, uint dwBufLen);
        [DllImport("imm32.dll")] static extern bool ImmReleaseContext(IntPtr hWnd, IntPtr himc);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, IntPtr wParam, StringBuilder lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
        static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);
        [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumChildProcDelegate cb, IntPtr lParam);
        delegate bool EnumChildProcDelegate(IntPtr hwnd, IntPtr lParam);
        [DllImport("oleacc.dll")]
        static extern uint AccessibleObjectFromWindow(IntPtr hwnd, uint dwObjectID, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppvObject);
        const uint OBJID_WINDOW = 0x00000000;
        const int CHILDID_SELF = 0;
        static readonly Guid IID_IAccessible = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
        [ComImport, Guid("618736E0-3C3D-11CF-810C-00AA00389B71"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAccessible
        {
            void get_accParent(out object ppdispParent);
            void get_accChildCount(out int pcountChildren);
            void get_accChild(object varChild, out object ppdispChild);
            void get_accName(object varChild, out string pszName);
            void get_accValue(object varChild, out string pszValue);
            void get_accDescription(object varChild, out string pszDescription);
            void get_accRole(object varChild, out object pvarRole);
            void get_accState(object varChild, out object pvarState);
            void get_accHelp(object varChild, out string pszHelp);
            void get_accHelpTopic(out string pszHelpFile, object varChild, out int pidTopic);
            void get_accKeyboardShortcut(object varChild, out string pszKeyboardShortcut);
            void get_accFocus(out object pvarChild);
            void get_accSelection(out object pvarChildren);
            void get_accDefaultAction(object varChild, out string pszDefaultAction);
            void accSelect(int flagsSelect, object varChild);
            void accLocation(out int pxLeft, out int pyTop, out int pcxWidth, out int pcyHeight, object varChild);
            void accNavigate(int navDir, object varStart, out object pvarEnd);
            void accHitTest(int xLeft, int yTop, out object pvarChild);
            void accDoDefaultAction(object varChild);
            void put_accName(object varChild, string szName);
            void put_accValue(object varChild, string szValue);
        }
        const uint GCS_COMPSTR = 0x0008;
        const uint WM_GETTEXT = 0x000D;
        const uint SMTO_ABORTIFHUNG = 0x0002;
        const int GWL_STYLE = -16;
        const int ES_PASSWORD = 0x0020;

        // ---- 文本候选 ----
        class Candidate
        {
            public AutomationElement Element;
            public IntPtr Hwnd;
            public string Source; // text | value | legacy | child | win32
            public bool CanSubscribe;
            public int WindowStart;
        }

        public static int Main(string[] args)
        {
            Console.InputEncoding = Utf8NoBom;
            Console.OutputEncoding = Utf8NoBom;
            EnvDebug = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("TYPING_INSIGHT_DEBUG"));
            pollTimer = new Timer(PollTick, null, Timeout.Infinite, Timeout.Infinite);
            healthTimer = new Timer(HealthTick, null, 5000, 5000);
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                HandleLine(line);
                if (Environment.HasShutdownStarted) break;
            }
            StopWatch();
            return 0;
        }

        // ================= 协议 =================
        static void Send(object obj) { lock (typeof(Program)) { Console.WriteLine(Json(obj)); } }
        static void SendReply(object id, object result) { Send(new Dictionary<string, object> { { "jsonrpc", "2.0" }, { "id", id ?? 0 }, { "result", result } }); }
        static void SendError(object id, string code, string message = null) { Send(new Dictionary<string, object> { { "jsonrpc", "2.0" }, { "id", id ?? 0 }, { "error", new Dictionary<string, object> { { "code", code }, { "message", message } } } }); }
        static void SendEvent(string name, IDictionary<string, object> ps) { Send(new Dictionary<string, object> { { "jsonrpc", "2.0" }, { "method", name }, { "params", ps } }); }

        static void HandleLine(string line)
        {
            object msg = null;
            try { msg = ParseJson(line); } catch { SendError(null, "INVALID_ARGUMENT", "bad json"); return; }
            var dict = msg as IDictionary<string, object>;
            if (dict == null) return;
            var id = dict.ContainsKey("id") ? dict["id"] : null;
            var method = dict.ContainsKey("method") ? dict["method"] as string : null;
            try
            {
                switch (method)
                {
                    case "hello":
                        authed = true;
                        SendReply(id, new Dictionary<string, object> { { "protocol", ProtocolVersion }, { "instanceId", InstanceId }, { "pid", Process.GetCurrentProcess().Id }, { "uia", "uia3" } });
                        break;
                    case "watch.start":
                        if (!authed) { SendError(id, "UNAUTHORIZED"); return; }
                        StartWatch();
                        SendReply(id, new Dictionary<string, object> { { "ok", true }, { "watching", watching } });
                        break;
                    case "watch.stop":
                        StopWatch();
                        SendReply(id, new Dictionary<string, object> { { "ok", true } });
                        break;
                    case "snapshot.request":
                        if (!authed) { SendError(id, "UNAUTHORIZED"); return; }
                        EmitSnapshot(true);
                        SendReply(id, new Dictionary<string, object> { { "ok", true } });
                        break;
                    case "diag.request":
                        if (!authed) { SendError(id, "UNAUTHORIZED"); return; }
                        SendReply(id, new Dictionary<string, object> { { "ok", true }, { "diag", CollectDiag(AutomationElement.FocusedElement) } });
                        break;
                    case "shutdown":
                        SendReply(id, new Dictionary<string, object> { { "ok", true } });
                        Environment.Exit(0);
                        break;
                    default:
                        SendError(id, "NOT_FOUND", "unknown method " + method);
                        break;
                }
            }
            catch (Exception ex) { SendError(id, "INTERNAL", ex.Message); }
        }

        // ================= 监听 =================
        static void StartWatch()
        {
            if (watching) return;
            try { Automation.AddAutomationFocusChangedEventHandler(OnFocusChanged); }
            catch (Exception ex1) { SendEvent("fault", new Dictionary<string, object> { { "code", "UIA_START_FAILED" }, { "step", "add-handler" }, { "message", ex1.Message } }); return; }
            watching = true;
            try { pollTimer.Change(500, 500); } catch (Exception ex2) { SendEvent("fault", new Dictionary<string, object> { { "code", "UIA_START_FAILED" }, { "step", "poll-timer" }, { "message", ex2.Message } }); return; }
            try { StartActivityWatcher(); } catch (Exception ex3) { SendEvent("fault", new Dictionary<string, object> { { "code", "UIA_START_FAILED" }, { "step", "activity-watcher" }, { "message", ex3.Message } }); return; }
            try { ReportFocus(AutomationElement.FocusedElement); } catch (Exception ex4) { SendEvent("fault", new Dictionary<string, object> { { "code", "UIA_START_FAILED" }, { "step", "report-focus" }, { "message", ex4.Message } }); }
        }

        static void StopWatch()
        {
            try { if (watching) Automation.RemoveAutomationFocusChangedEventHandler(OnFocusChanged); } catch { }
            DetachElement();
            watching = false;
            pollTimer.Change(Timeout.Infinite, Timeout.Infinite);
        }

        static void OnFocusChanged(object src, AutomationFocusChangedEventArgs e)
        {
            try { ReportFocus(AutomationElement.FocusedElement); } catch { }
        }

        static void HealthTick(object state)
        {
            try
            {
                SendEvent("health", new Dictionary<string, object> {
                    { "focusCount", focusCount }, { "snapCount", snapCount },
                    { "candidate", currentCandidate != null ? currentCandidate.Source : "none" },
                    { "imeActive", currentCandidate != null && currentCandidate.Source == "ime" },
                    { "idleMs", (long)IdleMs() },
                    { "sessionLocked", sessionLocked },
                    { "fgPid", (int)ForegroundPid() },
                    { "fgFullscreen", FullscreenOf(GetForegroundWindow()) },
                    { "focusClass", lastFocusClass }, { "focusType", lastFocusType }, { "focusFw", lastFw },
                    { "lastTextLen", lastTextLen }, { "watching", watching },
                });
            }
            catch { }
        }

        static void ReportFocus(AutomationElement el)
        {
            if (el == null) return;
            lastFgPid = ForegroundPid();
            DetachElement();
            currentElement = el;
            focusCount++;
            try { lastFocusClass = el.Current.ClassName; } catch { }
            try { lastFocusType = el.Current.ControlType.ProgrammaticName; } catch { }
            try { lastFw = el.Current.FrameworkId; } catch { }
            var pid = ElementPid(el);
            var hwnd = ElementHwnd(el);
            bool? isPwd = null;
            try { isPwd = el.Current.IsPassword; } catch { isPwd = null; }

            var info = new Dictionary<string, object> {
                { "pid", (int)pid }, { "hwnd", hwnd },
                { "windowPid", (int)WindowPidOf(new IntPtr(hwnd)) },
                { "windowClass", WindowClassOf(new IntPtr(hwnd)) },
                { "controlId", ControlIdOf(el) },
                { "isPassword", isPwd },
                { "tsUtcMs", UnixMs() },
            };
            if (isPwd == true)
            {
                currentCandidate = null;
                info["textPattern"] = "blocked";
                info["textSource"] = "none";
                SendEvent("focus.changed", info);
                SendEvent("password.changed", new Dictionary<string, object> { { "state", "password" }, { "controlId", info["controlId"] } });
                return;
            }
            if (isPwd != false)
            {
                // fail-closed：无法确认非密码框
                currentCandidate = null;
                info["textPattern"] = "unavailable";
                info["textSource"] = "unknown";
                SendEvent("focus.changed", info);
                return;
            }
            currentCandidate = FindCandidate(el);
            if (currentCandidate == null)
            {
                info["textPattern"] = "unavailable";
                info["textSource"] = "none";
                SendEvent("focus.changed", info);
                return;
            }
            info["textPattern"] = "available";
            info["textSource"] = currentCandidate.Source;
            SendEvent("focus.changed", info);
            // 事件订阅（TextPattern 支持变化事件时）
            if (currentCandidate.CanSubscribe && currentCandidate.Element != null)
            {
                try
                {
                    var tp = (TextPattern)currentCandidate.Element.GetCurrentPattern(TextPattern.Pattern);
                    textHandler = OnTextChanged;
                    Automation.AddAutomationEventHandler(TextPattern.TextChangedEvent, currentCandidate.Element, TreeScope.Element, textHandler);
                }
                catch (Exception exSub)
                {
                    SendEvent("fault", new Dictionary<string, object> { { "code", "TEXT_SUBSCRIBE_FAILED" }, { "message", exSub.Message } });
                }
            }
            lastPollText = null;
            EmitSnapshot(false);
            if (watching) pollTimer.Change(currentCandidate.Source == "ime" ? 200 : 500, currentCandidate.Source == "ime" ? 200 : 500);
        }

        static void OnTextChanged(object src, AutomationEventArgs e)
        {
            if (debounce == null)
            {
                debounce = new System.Timers.Timer(150);
                debounce.AutoReset = false;
                debounce.Elapsed += (s, a) => EmitSnapshot(false);
            }
            debounce.Stop();
            debounce.Start();
        }

        static long lastRediscoverMs = 0;
        static uint lastFgPid = 0;
        static bool sessionLocked = false;
        static uint lastFgPidForHeartbeat = 0;
        static WinEventDelegate fgHookProc = null;
        static IntPtr fgHook = IntPtr.Zero;
        static Thread activityThread = null;

        static uint ForegroundPid()
        {
            IntPtr fgw = GetForegroundWindow();
            if (fgw == IntPtr.Zero) return 0;
            uint pid;
            GetWindowThreadProcessId(fgw, out pid);
            return pid;
        }

        static string WindowClassOf(IntPtr hwnd)
        {
            try
            {
                if (hwnd == IntPtr.Zero) return null;
                IntPtr root = GetAncestor(hwnd, 2);
                if (root == IntPtr.Zero) root = hwnd;
                var sb = new StringBuilder(128);
                if (GetClassNameW(root, sb, 128) == 0) return null;
                return sb.ToString();
            }
            catch { return null; }
        }

        // 顶层窗口进程 pid：与前台追踪器同一域，用于按键关联
        // 全屏独占检测：无边框（无 WS_CAPTION）且窗口矩形覆盖所在显示器
        static bool FullscreenOf(IntPtr hwnd)
        {
            try
            {
                if (hwnd == IntPtr.Zero) return false;
                RECT r;
                if (!GetWindowRect(hwnd, out r)) return false;
                var mi = new MONITORINFO();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
                IntPtr mon = MonitorFromWindow(hwnd, 2);
                if (mon == IntPtr.Zero || !GetMonitorInfoW(mon, ref mi)) return false;
                if (r.left != mi.rcMonitor.left || r.top != mi.rcMonitor.top || r.right != mi.rcMonitor.right || r.bottom != mi.rcMonitor.bottom) return false;
                long style = GetWindowLongPtr64(hwnd, -16).ToInt64();
                return (style & 0x00C00000) == 0; // 无 WS_CAPTION → 无边框全屏
            }
            catch { return false; }
        }

        static uint IdleMs()
        {
            try
            {
                var li = new LASTINPUTINFO();
                li.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
                if (!GetLastInputInfo(ref li)) return 0;
                uint now = (uint)(GetTickCount64() & 0xFFFFFFFF);
                return now - li.dwTime; // uint 减法天然处理 tick 回绕
            }
            catch { return 0; }
        }

        static void OnForegroundWinEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
        {
            try
            {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return;
                if (pid == lastFgPidForHeartbeat) return;
                lastFgPidForHeartbeat = pid;
                SendEvent("activity.foreground", new Dictionary<string, object> { { "pid", (int)pid }, { "hwnd", hwnd.ToInt64() }, { "fullscreen", FullscreenOf(hwnd) } });
            }
            catch { }
        }

        static IntPtr ActivityWndProc(IntPtr h, uint m, IntPtr w, IntPtr l) { return DefWindowProcW(h, m, w, l); }

        static void ActivityThreadProc()
        {
            try
            {
                fgHookProc = OnForegroundWinEvent;
                fgHook = SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, fgHookProc, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND, OUTOFCONTEXT
                var cls = "TiActivityMsgWnd_" + InstanceId;
                var wc = new WNDCLASSEX();
                wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
                wc.lpfnWndProc = Marshal.GetFunctionPointerForDelegate((WndProcDelegate)ActivityWndProc);
                wc.hInstance = GetModuleHandle(null);
                wc.lpszClassName = cls;
                if (RegisterClassExW(ref wc) == 0) return;
                IntPtr hwnd = CreateWindowExW(0, cls, null, 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, GetModuleHandle(null), IntPtr.Zero); // HWND_MESSAGE
                if (hwnd != IntPtr.Zero) WTSRegisterSessionNotification(hwnd, 0); // NOTIFY_FOR_THIS_SESSION
                MSG msg;
                while (GetMessageW(out msg, IntPtr.Zero, 0, 0))
                {
                    if (msg.message == 0x02B1) // WM_WTS_SESSION_CHANGE
                    {
                        if (msg.wParam == (IntPtr)0x7) { sessionLocked = true; SendEvent("activity.session", new Dictionary<string, object> { { "locked", true } }); }
                        else if (msg.wParam == (IntPtr)0x8) { sessionLocked = false; SendEvent("activity.session", new Dictionary<string, object> { { "locked", false } }); }
                    }
                    DefWindowProcW(msg.hwnd, msg.message, msg.wParam, msg.lParam);
                }
                try { if (hwnd != IntPtr.Zero) WTSUnRegisterSessionNotification(hwnd); } catch { }
                try { if (fgHook != IntPtr.Zero) UnhookWinEvent(fgHook); } catch { }
            }
            catch { }
        }

        static void StartActivityWatcher()
        {
            if (activityThread != null) return;
            activityThread = new Thread(ActivityThreadProc);
            activityThread.IsBackground = true;
            activityThread.Start();
        }

        static uint WindowPidOf(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return 0;
            try
            {
                IntPtr root = GetAncestor(hwnd, 2);
                if (root == IntPtr.Zero) root = hwnd;
                uint pid;
                GetWindowThreadProcessId(root, out pid);
                return pid;
            }
            catch { return 0; }
        }
        static void PollTick(object state)
        {
            try
            {
                if (!watching) return;
                // 顶层窗口切换兜底：跨进程焦点事件可能丢失，按前台窗口 PID 变化主动重报
                uint fgPid = ForegroundPid();
                if (fgPid != 0 && fgPid != lastFgPid)
                {
                    var fe = AutomationElement.FocusedElement;
                    if (fe != null) { lastFgPid = fgPid; ReportFocus(fe); }
                    return;
                }
                if (currentCandidate == null)
                {
                    // 空输入框死锁修复：无候选时定期重新发现（2 秒节流）
                    var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    if (nowMs - lastRediscoverMs > 2000)
                    {
                        lastRediscoverMs = nowMs;
                        ReportFocus(AutomationElement.FocusedElement);
                    }
                    return;
                }
                // 始终轮询：微信内嵌 Chromium 可能不触发 TextChanged 事件（分析 DD-013 建议）
                var text = ReadCandidateText(currentCandidate);
                if (text == null) return;
                if (text != lastPollText)
                {
                    EmitSnapshot(false); // EmitSnapshot 内部读取并更新 lastPollText（修复双守卫吞快照）
                }
            }
            catch { }
        }

        static void EmitSnapshot(bool force)
        {
            if (currentElement == null || currentCandidate == null) return;
            bool? isPwd = null;
            try { isPwd = currentElement.Current.IsPassword; } catch { }
            if (isPwd == true) return;
            var text = ReadCandidateText(currentCandidate);
            if (text == null) return;
            if (!force && text == lastPollText) return;
            lastPollText = text;
            lastTextLen = text.Length;
            snapCount++;
            string composition = CompositionState(ElementHwnd(currentElement));
            int selStart = -1, selEnd = -1;
            if (currentCandidate.Source == "text" && currentCandidate.Element != null)
            {
                try
                {
                    var tp = (TextPattern)currentCandidate.Element.GetCurrentPattern(TextPattern.Pattern);
                    var range = tp.DocumentRange;
                    var sels = tp.GetSelection();
                    if (sels != null && sels.Length > 0)
                    {
                        selStart = TextPos(range, sels[0]);
                        selEnd = selStart;
                    }
                }
                catch { }
            }
            var snapshot = new Dictionary<string, object> {
                { "v", 1 }, { "type", "text.snapshot" },
                { "instanceId", InstanceId }, { "seq", ++seq },
                { "tsUtcMs", UnixMs() },
                { "pid", (int)ElementPid(currentElement) },
                { "hwnd", ElementHwnd(currentElement) },
                { "windowPid", (int)WindowPidOf(new IntPtr(ElementHwnd(currentElement))) },
                { "controlId", ControlIdOf(currentElement) },
                { "isPassword", false },
                { "textPattern", currentCandidate.Source },
                { "composition", composition },
                { "selectionStart", selStart }, { "selectionEnd", selEnd },
                { "textWindowStart", currentCandidate.WindowStart },
                { "text", text },
            };
            if (EnvDebug)
            {
                var reads = new Dictionary<string, object>();
                try
                {
                    TextPattern tpd;
                    if (TryTextPattern(currentCandidate.Element, out tpd))
                    {
                        int wsd;
                        var tr = TailTextOf(tpd, out wsd);
                        if (tr == null) { try { tr = tpd.DocumentRange.GetText(MaxTextChars); } catch { } }
                        reads["textPatternRaw"] = Truncate(tr, 400);
                        reads["textPatternWindowStart"] = wsd;
                    }
                    else { reads["textPatternRaw"] = null; }
                    ValuePattern vpd;
                    if (TryValuePattern(currentCandidate.Element, out vpd)) reads["valueRaw"] = Truncate(ValueOf(vpd), 400);
                    else reads["valueRaw"] = null;
                    reads["chosenSource"] = currentCandidate.Source;
                    reads["chosenText"] = Truncate(text, 400);
                }
                catch { }
                snapshot["debugReads"] = reads;
            }
            SendEvent("text.snapshot", snapshot);
        }

        static void DetachElement()
        {
            try
            {
                if (textHandler != null && currentElement != null && currentCandidate != null && currentCandidate.Element != null)
                    Automation.RemoveAutomationEventHandler(TextPattern.TextChangedEvent, currentCandidate.Element, textHandler);
            }
            catch { }
            textHandler = null;
            currentElement = null;
            currentCandidate = null;
            lastPollText = null;
        }

        // ================= 候选文本源链 =================
        static bool TryTextPattern(AutomationElement el, out TextPattern tp)
        {
            tp = null;
            try { object p; if (el.TryGetCurrentPattern(TextPattern.Pattern, out p)) { tp = (TextPattern)p; return true; } } catch { }
            return false;
        }
        static bool TryValuePattern(AutomationElement el, out ValuePattern vp)
        {
            vp = null;
            try { object p; if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) { vp = (ValuePattern)p; return true; } } catch { }
            return false;
        }
        // MSAA 直连（.NET Framework 4.8 无 LegacyIAccessiblePattern 托管类）
        static string LegacyValue(AutomationElement el)
        {
            try
            {
                IntPtr hwnd = new IntPtr(el.Current.NativeWindowHandle);
                if (hwnd == IntPtr.Zero) return null;
                object accObj = null;
                var g = IID_IAccessible;
                var hr = AccessibleObjectFromWindow(hwnd, OBJID_WINDOW, ref g, out accObj);
                if (hr != 0 || accObj == null) return null;
                var acc = (IAccessible)accObj;
                string value = null;
                acc.get_accValue(CHILDID_SELF, out value);
                return value;
            }
            catch { }
            return null;
        }
        static string TextOf(TextPattern tp) { int ws; return TailTextOf(tp, out ws); }
        // 读取文档末尾 MaxTextChars 窗口（聊天类大文档从尾部读取，避免截断边界抖动）
        static string TailTextOf(TextPattern tp, out int windowStart)
        {
            windowStart = -1;
            try
            {
                var r = tp.DocumentRange.Clone();
                // 折叠到文档末尾（Start 端点移到 End 端点处）
                r.MoveEndpointByRange(TextPatternRangeEndpoint.Start, r, TextPatternRangeEndpoint.End);
                // Start 端点向文档开头回移 MaxTextChars → 真正的末尾窗口
                r.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -MaxTextChars);
                return r.GetText(MaxTextChars);
            }
            catch { return null; }
        }
        static string ValueOf(ValuePattern vp) { try { return vp.Current.Value; } catch { return null; } }

        // IME 提交串/组合串读取（GCS_RESULTSTR 读取不消耗，应用仍可正常取到）
        static string ImmRead(IntPtr hwnd, uint flag)
        {
            try
            {
                var himc = ImmGetContext(hwnd);
                if (himc == IntPtr.Zero) return null;
                try
                {
                    int len = ImmGetCompositionStringW(himc, flag, IntPtr.Zero, 0);
                    if (len <= 0) return null;
                    IntPtr buf = Marshal.AllocHGlobal(len + 2);
                    try
                    {
                        ImmGetCompositionStringW(himc, flag, buf, (uint)(len + 2));
                        return Marshal.PtrToStringUni(buf);
                    }
                    finally { Marshal.FreeHGlobal(buf); }
                }
                finally { ImmReleaseContext(hwnd, himc); }
            }
            catch { return null; }
        }
        static string ReadCandidateText(Candidate c)
        {
            if (c == null) return null;
            try
            {
                if (c.Source == "win32") return Win32GetText(c.Hwnd);
                if (c.Source == "legacy") return LegacyValue(c.Element);
                if (c.Source == "ime") return ImmRead(new IntPtr(ElementHwnd(c.Element)), GCS_RESULTSTR) ?? ImmRead(new IntPtr(ElementHwnd(c.Element)), GCS_COMPSTR);
                // text/value 候选：两种模式都读，优先非空者（空 TextPattern 不遮蔽 ValuePattern）
                string t = null, v = null;
                TextPattern tp;
                if (TryTextPattern(c.Element, out tp))
                {
                    int ws;
                    t = TailTextOf(tp, out ws);
                    if (t == null) { try { t = tp.DocumentRange.GetText(MaxTextChars); } catch { } }
                    if (t != null) c.WindowStart = ws;
                }
                ValuePattern vp;
                if (TryValuePattern(c.Element, out vp)) v = ValueOf(vp);
                if (!string.IsNullOrEmpty(t)) return t;
                if (!string.IsNullOrEmpty(v)) return v;
                return t ?? v;
            }
            catch { }
            return null;
        }

        static bool TextPatternNonEmpty(AutomationElement el)
        {
            try
            {
                TextPattern tp;
                if (TryTextPattern(el, out tp))
                {
                    // 先轻量探测（256 字符，Chromium 提供器可靠）
                    var probe = tp.DocumentRange.GetText(256);
                    if (!string.IsNullOrEmpty(probe)) return true;
                    int ws;
                    var t = TailTextOf(tp, out ws);
                    return !string.IsNullOrEmpty(t);
                }
            }
            catch { }
            return false;
        }
        static bool ValuePatternNonEmpty(AutomationElement el)
        {
            try { ValuePattern vp; if (TryValuePattern(el, out vp)) { var v = ValueOf(vp); return !string.IsNullOrEmpty(v); } } catch { }
            return false;
        }

        static Candidate FindCandidate(AutomationElement focus)
        {
            if (focus == null) return null;
            // 0) Document 级焦点（对话页面/文档）优先锁定输入框，防止把页面内容当输入采集
            try
            {
                if (focus.Current.ControlType == ControlType.Document)
                {
                    var ed = FindDescendantCandidate(focus, focus.Current.ProcessId);
                    if (ed != null && ed.Element != null && ed.Element.Current.ControlType == ControlType.Edit) return ed;
                    // 输入框可能是焦点元素的兄弟：从顶层窗口选「可聚焦且面积最大」的 Edit
                    var be = FindBestRootEdit(focus);
                    if (be != null) return be;
                }
            }
            catch { }
            // 1) 焦点元素 TextPattern（Pattern 可用即接受，允许初始文本为空——修复空输入框死锁）
            TextPattern tp;
            if (TryTextPattern(focus, out tp)) return new Candidate { Element = focus, Source = "text", CanSubscribe = true };
            // 2) 焦点元素 ValuePattern
            ValuePattern vp0;
            if (TryValuePattern(focus, out vp0)) return new Candidate { Element = focus, Source = "value", CanSubscribe = false };
            // 3) 祖先 TextPattern（最近者）——RawView 防止跳过 Chromium 层
            var anc = focus;
            for (int d = 0; d < 8; d++)
            {
                try { anc = TreeWalker.RawViewWalker.GetParent(anc); } catch { anc = null; }
                if (anc == null) break;
                if (TryTextPattern(anc, out tp)) return new Candidate { Element = anc, Source = "text", CanSubscribe = true };
            }
            // 4) 祖先 ValuePattern
            anc = focus;
            for (int d = 0; d < 8; d++)
            {
                ValuePattern vp1;
                if (TryValuePattern(anc, out vp1)) return new Candidate { Element = anc, Source = "value", CanSubscribe = false };
                try { anc = TreeWalker.RawViewWalker.GetParent(anc); } catch { anc = null; }
                if (anc == null) break;
            }
            // 4) 焦点/祖先 LegacyIAccessible.Value
            anc = focus;
            for (int d = 0; d < 6; d++)
            {
                var v = LegacyValue(anc);
                if (!string.IsNullOrEmpty(v)) return new Candidate { Element = anc, Source = "legacy", CanSubscribe = false };
                try { anc = TreeWalker.ControlViewWalker.GetParent(anc); } catch { anc = null; }
                if (anc == null) break;
            }
            // 5) LegacyIAccessible（MSAA）
            anc = focus;
            for (int d = 0; d < 6; d++)
            {
                var v = LegacyValue(anc);
                if (!string.IsNullOrEmpty(v)) return new Candidate { Element = anc, Source = "legacy", CanSubscribe = false };
                try { anc = TreeWalker.ControlViewWalker.GetParent(anc); } catch { anc = null; }
                if (anc == null) break;
            }
            // 6) 同 PID 子孙 Edit/Document
            int pid = 0; try { pid = focus.Current.ProcessId; } catch { }
            var child = FindDescendantCandidate(focus, pid);
            if (child != null) return child;
            // 7) 前台窗口树根兜底（RawView 深度 256，找同 PID 有文本的 Document/Edit）
            var rootCandidate = FindCandidateFromRoot(focus);
            if (rootCandidate != null) return rootCandidate;
            // 8) Win32 Edit/RichEdit（白名单兜底）
            var w = FindWin32Edit(focus);
            if (w != IntPtr.Zero) return new Candidate { Hwnd = w, Source = "win32", CanSubscribe = false };
            // 9) IME 通道兜底：无 UIA 支持的封闭渲染（微信 MMUI/Qt 等）——轮询输入法提交串
            return new Candidate { Element = focus, Source = "ime", CanSubscribe = false };
        }

        // Document 级焦点时，从顶层窗口选「可聚焦且面积最大」的 Edit（会话输入框通常为窗口内最大编辑区）
        static Candidate FindBestRootEdit(AutomationElement focus)
        {
            try
            {
                int pid = focus.Current.ProcessId;
                IntPtr hwnd = new IntPtr(focus.Current.NativeWindowHandle);
                if (hwnd == IntPtr.Zero) hwnd = GetForegroundWindow();
                if (hwnd == IntPtr.Zero) return null;
                var root = AutomationElement.FromHandle(hwnd);
                var walker = TreeWalker.RawViewWalker;
                var queue = new Queue<AutomationElement>();
                queue.Enqueue(root);
                int budget = 300;
                Candidate best = null;
                double bestArea = 0;
                while (queue.Count > 0 && budget-- > 0)
                {
                    var node = queue.Dequeue();
                    AutomationElement child = null;
                    try { child = walker.GetFirstChild(node); } catch { }
                    while (child != null)
                    {
                        budget--;
                        AutomationElement next = null;
                        try { next = walker.GetNextSibling(child); } catch { }
                        try
                        {
                            if (child.Current.ProcessId == pid && !child.Current.IsPassword && child.Current.ControlType == ControlType.Edit)
                            {
                                bool kb = true;
                                try { kb = child.Current.IsKeyboardFocusable; } catch { }
                                bool enabled = true;
                                try { enabled = child.Current.IsEnabled; } catch { }
                                if (kb && enabled)
                                {
                                    Candidate cand = null;
                                    TextPattern btp;
                                    if (TryTextPattern(child, out btp)) cand = new Candidate { Element = child, Source = "text", CanSubscribe = true };
                                    else { ValuePattern bvp; if (TryValuePattern(child, out bvp)) cand = new Candidate { Element = child, Source = "value", CanSubscribe = false }; }
                                    if (cand != null)
                                    {
                                        double area = 0;
                                        try { var rct = child.Current.BoundingRectangle; if (!rct.IsEmpty) area = rct.Width * rct.Height; } catch { }
                                        if (area > bestArea) { bestArea = area; best = cand; }
                                    }
                                }
                            }
                            if (budget > 0) queue.Enqueue(child);
                        }
                        catch { }
                        child = next;
                    }
                }
                return best;
            }
            catch { return null; }
        }

        static Candidate FindCandidateFromRoot(AutomationElement focus)
        {
            try
            {
                int pid = focus.Current.ProcessId;
                IntPtr hwnd = new IntPtr(focus.Current.NativeWindowHandle);
                if (hwnd == IntPtr.Zero) hwnd = GetForegroundWindow();
                if (hwnd == IntPtr.Zero) return null;
                var root = AutomationElement.FromHandle(hwnd);
                var walker = TreeWalker.RawViewWalker;
                var queue = new Queue<AutomationElement>();
                queue.Enqueue(root);
                int budget = 256;
                Candidate docFallback = null;
                while (queue.Count > 0 && budget-- > 0)
                {
                    var node = queue.Dequeue();
                    AutomationElement child = null;
                    try { child = walker.GetFirstChild(node); } catch { }
                    while (child != null)
                    {
                        budget--;
                        AutomationElement next = null;
                        try { next = walker.GetNextSibling(child); } catch { }
                        try
                        {
                            if (child.Current.ProcessId == pid && !child.Current.IsPassword)
                            {
                                var ct = child.Current.ControlType;
                                if (ct == ControlType.Edit || ct == ControlType.Document)
                                {
                                    TextPattern rtp;
                                    if (TryTextPattern(child, out rtp))
                                    {
                                        var cand = new Candidate { Element = child, Source = "text", CanSubscribe = true };
                                        if (ct == ControlType.Edit) return cand;
                                        if (docFallback == null) docFallback = cand;
                                    }
                                    else
                                    {
                                        ValuePattern rvp;
                                        if (TryValuePattern(child, out rvp))
                                        {
                                            var cand = new Candidate { Element = child, Source = "value", CanSubscribe = false };
                                            if (ct == ControlType.Edit) return cand;
                                            if (docFallback == null) docFallback = cand;
                                        }
                                    }
                                }
                                if (budget > 0) queue.Enqueue(child);
                            }
                        }
                        catch { }
                        child = next;
                    }
                }
                return docFallback;
            }
            catch { }
            return null;
        }

        static Candidate FindDescendantCandidate(AutomationElement focus, int pid)
        {
            var walker = TreeWalker.RawViewWalker;
            var queue = new Queue<AutomationElement>();
            queue.Enqueue(focus);
            int budget = 96;
            Candidate docFallback = null;
            while (queue.Count > 0 && budget-- > 0)
            {
                var node = queue.Dequeue();
                AutomationElement child = null;
                try { child = walker.GetFirstChild(node); } catch { }
                while (child != null)
                {
                    budget--;
                    AutomationElement next = null;
                    try { next = walker.GetNextSibling(child); } catch { }
                    try
                    {
                        int cpid = child.Current.ProcessId;
                        if (cpid == pid && !child.Current.IsPassword)
                        {
                            var ct = child.Current.ControlType;
                            if (ct == ControlType.Edit || ct == ControlType.Document)
                            {
                                TextPattern ctp;
                                if (TryTextPattern(child, out ctp))
                                {
                                    var cand = new Candidate { Element = child, Source = "text", CanSubscribe = true };
                                    if (ct == ControlType.Edit) return cand;
                                    if (docFallback == null) docFallback = cand;
                                }
                                else
                                {
                                    ValuePattern cvp;
                                    if (TryValuePattern(child, out cvp))
                                    {
                                        var cand = new Candidate { Element = child, Source = "value", CanSubscribe = false };
                                        if (ct == ControlType.Edit) return cand;
                                        if (docFallback == null) docFallback = cand;
                                    }
                                }
                            }
                            if (budget > 0) queue.Enqueue(child);
                        }
                    }
                    catch { }
                    child = next;
                }
            }
            return docFallback;
        }

        static List<IntPtr> collected = new List<IntPtr>();
        static bool EnumChildProc(IntPtr hwnd, IntPtr lParam) { if (collected.Count < 64) collected.Add(hwnd); return true; }
        static IntPtr FindWin32Edit(AutomationElement focus)
        {
            try
            {
                IntPtr root = new IntPtr(focus.Current.NativeWindowHandle);
                if (root == IntPtr.Zero) return IntPtr.Zero;
                collected = new List<IntPtr>();
                EnumChildWindows(root, EnumChildProc, IntPtr.Zero);
                foreach (var hwnd in collected)
                {
                    var cls = new StringBuilder(64);
                    GetClassNameW(hwnd, cls, 64);
                    var cn = cls.ToString();
                    if (!(cn.StartsWith("Edit") || cn.StartsWith("RichEdit"))) continue;
                    var style = GetWindowLongPtr64(hwnd, GWL_STYLE).ToInt64();
                    if ((style & ES_PASSWORD) != 0) continue;
                    return hwnd;
                }
            }
            catch { }
            return IntPtr.Zero;
        }
        static string Win32GetText(IntPtr hwnd)
        {
            try
            {
                var sb = new StringBuilder(MaxTextChars);
                IntPtr res;
                var r = SendMessageTimeoutW(hwnd, WM_GETTEXT, new IntPtr(MaxTextChars - 1), sb, SMTO_ABORTIFHUNG, 150, out res);
                return r != IntPtr.Zero ? sb.ToString() : null;
            }
            catch { return null; }
        }

        // ================= 无内容诊断 =================
        static Dictionary<string, object> NodeInfo(AutomationElement el)
        {
            if (el == null) return null;
            var d = new Dictionary<string, object>();
            try { d["controlType"] = el.Current.ControlType.ProgrammaticName; } catch { }
            try { d["className"] = el.Current.ClassName; } catch { }
            try { d["frameworkId"] = el.Current.FrameworkId; } catch { }
            try { d["isPassword"] = el.Current.IsPassword; } catch { }
            try { d["hasKeyboardFocus"] = el.Current.HasKeyboardFocus; } catch { }
            try { d["isKeyboardFocusable"] = el.Current.IsKeyboardFocusable; } catch { }
            var pats = new Dictionary<string, object>();
            try { object p; pats["text"] = el.TryGetCurrentPattern(TextPattern.Pattern, out p); } catch { }
            try { object p; pats["value"] = el.TryGetCurrentPattern(ValuePattern.Pattern, out p); } catch { }
            try { pats["legacy"] = !string.IsNullOrEmpty(LegacyValue(el)); } catch { }
            d["patterns"] = pats;
            int len = -1;
            try { TextPattern tp; if (TryTextPattern(el, out tp)) { var t = tp.DocumentRange.GetText(256); len = t != null ? t.Length : -2; } } catch { }
            try { if (len < 0) { ValuePattern vp; if (TryValuePattern(el, out vp)) { var v = vp.Current.Value; len = v != null ? v.Length : -2; } } } catch { }
            try { if (len < 0) { var lv = LegacyValue(el); len = lv != null ? lv.Length : -2; } } catch { }
            d["textLen"] = len;
            try { var r = el.Current.BoundingRectangle; d["rect"] = new Dictionary<string, object> { { "l", (int)r.Left }, { "t", (int)r.Top }, { "r", (int)r.Right }, { "b", (int)r.Bottom } }; } catch { }
            return d;
        }

        static Dictionary<string, object> CollectDiag(AutomationElement focus)
        {
            var out2 = new Dictionary<string, object>();
            out2["focus"] = NodeInfo(focus);
            var anc = new List<object>();
            var el = focus;
            for (int i = 0; i < 6; i++)
            {
                try { el = TreeWalker.ControlViewWalker.GetParent(el); } catch { el = null; }
                if (el == null) break;
                anc.Add(NodeInfo(el));
            }
            out2["ancestors"] = anc;
            var kids = new List<object>();
            int pid = 0; try { pid = focus.Current.ProcessId; } catch { }
            var walker = TreeWalker.RawViewWalker;
            var queue = new Queue<AutomationElement>();
            queue.Enqueue(focus);
            while (queue.Count > 0 && kids.Count < 64)
            {
                var node = queue.Dequeue();
                AutomationElement child = null;
                try { child = walker.GetFirstChild(node); } catch { }
                while (child != null && kids.Count < 64)
                {
                    AutomationElement next = null;
                    try { next = walker.GetNextSibling(child); } catch { }
                    try { if (child.Current.ProcessId == pid) kids.Add(NodeInfo(child)); } catch { }
                    child = next;
                }
            }
            out2["children"] = kids;
            out2["candidate"] = currentCandidate != null ? currentCandidate.Source : "none";
            return out2;
        }

        // ================= 工具 =================
        static int TextPos(TextPatternRange document, TextPatternRange sub)
        {
            try { return document.CompareEndpoints(TextPatternRangeEndpoint.Start, sub, TextPatternRangeEndpoint.Start); } catch { return -1; }
        }
        static string CompositionState(long hwndValue)
        {
            try
            {
                var hwnd = new IntPtr(hwndValue);
                var himc = ImmGetContext(hwnd);
                if (himc == IntPtr.Zero) return "unknown";
                try
                {
                    int len = ImmGetCompositionStringW(himc, GCS_COMPSTR, IntPtr.Zero, 0);
                    return len > 0 ? "composing" : "committed";
                }
                finally { ImmReleaseContext(hwnd, himc); }
            }
            catch { return "unknown"; }
        }
        static uint ElementPid(AutomationElement el) { try { return (uint)el.Current.ProcessId; } catch { return 0; } }
        static long ElementHwnd(AutomationElement el) { try { return el.Current.NativeWindowHandle; } catch { return 0; } }
        static string ControlIdOf(AutomationElement el)
        {
            try
            {
                var rt = el.GetRuntimeId();
                var sb = new StringBuilder();
                foreach (var v in rt) sb.Append(v).Append(',');
                using (var sha = SHA256.Create())
                {
                    var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(sb.ToString()));
                    return "uia:" + BitConverter.ToString(hash, 0, 12).Replace("-", "").ToLowerInvariant();
                }
            }
            catch { return "uia:unknown"; }
        }
        static long UnixMs() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
        static string Truncate(string s, int n) { if (s == null) return null; return s.Length <= n ? s : s.Substring(0, n); }

        // ================= JSON =================
        static string Json(object o)
        {
            var sb = new StringBuilder();
            AppendJson(sb, o);
            return sb.ToString();
        }
        static void AppendJson(StringBuilder sb, object o)
        {
            if (o == null) { sb.Append("null"); return; }
            var s = o as string;
            if (s != null) { sb.Append('"'); foreach (var c in s) { if (c == '"' || c == (char)92) sb.Append((char)92); if (c < 0x20) sb.Append((char)92).Append('u').Append(((int)c).ToString("x4")); else sb.Append(c); } sb.Append('"'); return; }
            var b = o as bool?;
            if (b.HasValue) { sb.Append(b.Value ? "true" : "false"); return; }
            var i = o as int?;
            if (i.HasValue) { sb.Append(i.Value); return; }
            var l = o as long?;
            if (l.HasValue) { sb.Append(l.Value); return; }
            var d = o as double?;
            if (d.HasValue) { sb.Append(d.Value.ToString(System.Globalization.CultureInfo.InvariantCulture)); return; }
            var dict = o as IDictionary<string, object>;
            if (dict != null)
            {
                sb.Append('{');
                bool first = true;
                foreach (var kv in dict) { if (!first) sb.Append(','); first = false; sb.Append('"').Append(kv.Key).Append('"').Append(':'); AppendJson(sb, kv.Value); }
                sb.Append('}');
                return;
            }
            var list = o as IEnumerable<object>;
            if (list != null && !(o is string))
            {
                sb.Append('[');
                bool first = true;
                foreach (var item in list) { if (!first) sb.Append(','); first = false; AppendJson(sb, item); }
                sb.Append(']');
                return;
            }
            sb.Append("null");
        }

        static object ParseJson(string s)
        {
            int i = 0;
            var v = ParseValue(s, ref i);
            SkipWs(s, ref i);
            return v;
        }
        static void SkipWs(string s, ref int i) { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }
        static object ParseValue(string s, ref int i)
        {
            SkipWs(s, ref i);
            if (i >= s.Length) return null;
            char c = s[i];
            if (c == '{') return ParseObj(s, ref i);
            if (c == '[') { var list = new List<object>(); i++; SkipWs(s, ref i); while (i < s.Length && s[i] != ']') { list.Add(ParseValue(s, ref i)); SkipWs(s, ref i); if (i < s.Length && s[i] == ',') i++; } i++; return list; }
            if (c == '"') return ParseStr(s, ref i);
            if (c == 't') { i += 4; return true; }
            if (c == 'f') { i += 5; return false; }
            if (c == 'n') { i += 4; return null; }
            var start = i;
            while (i < s.Length && (char.IsDigit(s[i]) || s[i] == '-' || s[i] == '+' || s[i] == '.' || s[i] == 'e' || s[i] == 'E')) i++;
            var num = s.Substring(start, i - start);
            long l; double d;
            if (long.TryParse(num, out l)) return l;
            if (double.TryParse(num, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d)) return d;
            return 0;
        }
        static object ParseObj(string s, ref int i)
        {
            var dict = new Dictionary<string, object>();
            i++; SkipWs(s, ref i);
            while (i < s.Length && s[i] != '}')
            {
                SkipWs(s, ref i);
                var key = ParseStr(s, ref i);
                SkipWs(s, ref i);
                if (s[i] == ':') i++;
                var val = ParseValue(s, ref i);
                dict[key] = val;
                SkipWs(s, ref i);
                if (i < s.Length && s[i] == ',') i++;
            }
            i++;
            return dict;
        }
        static string ParseStr(string s, ref int i)
        {
            var sb = new StringBuilder();
            i++;
            while (i < s.Length)
            {
                char c = s[i];
                if (c == '"') { i++; break; }
                if (c == (char)92)
                {
                    i++;
                    char e = s[i];
                    if (e == 'u') { sb.Append((char)Convert.ToInt32(s.Substring(i + 1, 4), 16)); i += 5; continue; }
                    if (e == 'n') sb.Append((char)10); else if (e == 't') sb.Append((char)9); else if (e == 'r') sb.Append((char)13); else sb.Append(e);
                    i++;
                    continue;
                }
                sb.Append(c);
                i++;
            }
            return sb.ToString();
        }
    }
}
