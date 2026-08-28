/* typing-insight client half — 仪表盘（M4）：状态横幅 + 概览卡片 + 应用占比 + 时间热力 + 热度词 + 周趋势 + 数据路径 + 勾选式范围设置 */
window.__ModuleLoader__.load({
  id: "@sharelights/dsh-typing-insight",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");
    var el = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useCallback = React.useCallback;

    function api(method, params) {
      return fetch("/typing/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ method: method, params: params || {} }),
      }).then(function (r) { return r.json(); });
    }
    function pct(n, total) { return total > 0 ? Math.round((n / total) * 100) : 0; }
    function kb(n) { return Math.round((n || 0) / 1024); }
    function todayKey() { return new Date(Date.now() + 480 * 60000).toISOString().slice(0, 10); }

    var st = {
      root: { display: "flex", flexDirection: "column", gap: 14, padding: "4px 0", width: "100%", maxWidth: 900, boxSizing: "border-box" },
      grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 },
      card: { border: "1px solid rgba(128,128,128,.3)", borderRadius: 8, padding: "12px 14px" },
      sec: { fontSize: "0.95em", fontWeight: 600, marginBottom: 8 },
      sub: { fontSize: "0.8em", opacity: 0.55 },
      warn: { color: "#e0a24a", fontSize: "0.78em", whiteSpace: "nowrap" },
      row: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" },
      btn: { border: "1px solid rgba(128,128,128,.35)", background: "transparent", borderRadius: 6, padding: "4px 12px", fontSize: "0.85em", cursor: "pointer", color: "inherit" },
      btnOn: { border: "1px solid rgba(90,140,255,.6)", background: "rgba(90,140,255,.22)", borderRadius: 6, padding: "4px 12px", fontSize: "0.85em", cursor: "pointer", color: "inherit", fontWeight: 600 },
      input: { border: "1px solid rgba(128,128,128,.35)", background: "transparent", borderRadius: 6, padding: "4px 10px", fontSize: "0.85em", color: "inherit", minWidth: 200 },
      err: { color: "#e0675a", fontSize: "0.82em" },
      kpi: { fontSize: "1.35em", fontWeight: 600 },
      kpiL: { fontSize: "0.78em", opacity: 0.55 },
      barRow: { display: "flex", alignItems: "center", gap: 8, marginBottom: 6 },
      barName: { width: 150, minWidth: 90, fontSize: "0.82em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      barTrack: { flex: 1, height: 12, background: "rgba(128,128,128,.15)", borderRadius: 6, overflow: "hidden" },
      barFill: { height: "100%", background: "rgba(90,140,255,.65)", borderRadius: 6 },
      barVal: { width: 90, fontSize: "0.75em", opacity: 0.65, textAlign: "right" },
      heatWrap: { display: "grid", gridTemplateColumns: "repeat(12, 1fr)", gap: 4 },
      heatCell: { height: 20, borderRadius: 3, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "0.62em", opacity: 0.85 },
      kwWrap: { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "baseline" },
      kw: { borderRadius: 6, padding: "2px 8px", background: "rgba(90,140,255,.16)", border: "1px solid rgba(90,140,255,.35)", color: "inherit" },
      weekWrap: { display: "flex", gap: 6, alignItems: "flex-end", height: 90 },
      weekCol: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 },
      weekBar: { width: "70%", background: "rgba(90,140,255,.6)", borderRadius: 3, minHeight: 2 },
      weekL: { fontSize: "0.66em", opacity: 0.6 },
      path: { fontFamily: "Consolas, monospace", fontSize: "0.78em", wordBreak: "break-all", background: "rgba(128,128,128,.1)", borderRadius: 6, padding: "6px 8px", margin: "6px 0" },
      appRow: { display: "flex", alignItems: "center", gap: 8, padding: "5px 0", borderBottom: "1px solid rgba(128,128,128,.12)" },
      check: { width: 16, height: 16, cursor: "pointer", accentColor: "#5a8cff" },
      badge: { display: "inline-block", borderRadius: 4, padding: "1px 6px", fontSize: "0.75em", border: "1px solid rgba(128,128,128,.35)" },
    };

    function KpiCard(props) { return el("div", { style: st.card }, el("div", { style: st.kpiL }, props.label), el("div", { style: props.small ? Object.assign({}, st.kpi, { fontSize: "1.05em", whiteSpace: "nowrap" }) : st.kpi }, props.value), props.hint ? el("div", { style: st.sub }, props.hint) : null); }

    function Overview(props) {
      var d = props.day || {};
      var s = props.status || {};
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "今日概览 (" + (d.date || "-") + ")"),
        el("div", { style: st.grid },
          el(KpiCard, { label: "输入字数", value: d.inputUnits || 0, hint: "汉字 " + (d.cjkChars || 0) + " + 英文词 " + (d.latinWords || 0) }),
          el(KpiCard, { label: "按键数", value: d.keyCount || 0, hint: "今日非修饰键" }),
          el(KpiCard, { label: "文本条数", value: d.textRecords || 0, hint: "脱敏命中 " + (d.redactionCount || 0) }),
          el(KpiCard, { label: "活跃时长", value: (d.activeMinutes || 0) + " 分", hint: d.speed != null ? "约 " + d.speed + " 字/分钟" : "数据不足" }),
          el(KpiCard, { label: "数据库", value: kb(s.dbSizeBytes) + " KB", hint: "本地存储" }),
          el(KpiCard, { label: "汇总信息", small: true, value: mm(s.usageToday ? s.usageToday.foregroundActiveMs : 0) + " 分 · " + (d.inputUnits || 0) + " 字", hint: "总活动时长 + 输入字数" })
        )
      );
    }

    function AppBars(props) {
      var apps = (props.day && props.day.apps) || [];
      var total = 0;
      apps.forEach(function (a) { total += a.units || 0; });
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "应用占比（按字数）"),
        apps.length === 0 ? el("div", { style: st.sub }, "今天还没有输入数据。") :
          apps.slice(0, 12).map(function (a) {
            var ratio = pct(a.units || 0, total);
            return el("div", { key: a.appKey, style: st.barRow },
              el("div", { style: st.barName, title: a.appKey }, a.name),
              el("div", { style: st.barTrack }, el("div", { style: Object.assign({}, st.barFill, { width: Math.max(ratio, a.units > 0 ? 2 : 0) + "%" }) })),
              el("div", { style: st.barVal }, ratio + "% · " + a.units + "字/" + a.keys + "键")
            );
          })
      );
    }

    function Heatmap(props) {
      var hours = (props.day && props.day.hours) || [];
      var max = 0;
      hours.forEach(function (h) { var v = h.keys + (h.units || 0) * 2; if (v > max) max = v; });
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "输入时间热力（今日 24 小时）"),
        hours.length === 0 ? el("div", { style: st.sub }, "今天还没有输入数据。") :
          el("div", { style: st.heatWrap },
            hours.map(function (h) {
              var v = h.keys + (h.units || 0) * 2;
              var alpha = max > 0 ? 0.12 + 0.75 * (v / max) : 0.12;
              return el("div", { key: h.hour, style: Object.assign({}, st.heatCell, { background: "rgba(90,140,255," + alpha.toFixed(2) + ")" }), title: h.hour + ":00 — 键 " + h.keys + " / 字 " + h.units },
                el("span", null, h.hour)
              );
            })
          )
      );
    }

    function Keywords(props) {
      var kws = (props.ana && props.ana.keywords) || [];
      var max = 1;
      kws.forEach(function (k) { if (k.count > max) max = k.count; });
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "热度词（今日内容分析）"),
        kws.length === 0 ? el("div", { style: st.sub }, "暂无可分析文本（本地分词，仅统计不含内容上传）。") :
          el("div", { style: st.kwWrap },
            kws.slice(0, 30).map(function (k) {
              var size = 0.78 + 0.9 * (k.count / max);
              return el("span", { key: k.word, style: Object.assign({}, st.kw, { fontSize: size.toFixed(2) + "em" }) }, k.word + " " + k.count);
            })
          ),
        props.ana && props.ana.summary ? el("div", { style: Object.assign({}, st.sub, { marginTop: 10 }) }, "摘要: " + props.ana.summary) : null
      );
    }

    function WeekTrend(props) {
      var trend = (props.report && props.report.trend) || [];
      var max = 1;
      trend.forEach(function (t) { if (t.inputUnits > max) max = t.inputUnits; });
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "近 7 日字数趋势"),
        trend.length === 0 ? el("div", { style: st.sub }, "暂无数据。") :
          el("div", { style: st.weekWrap },
            trend.map(function (t) {
              var h = Math.max(2, Math.round(84 * (t.inputUnits / max)));
              return el("div", { key: t.date, style: st.weekCol },
                el("div", { style: st.sub }, t.inputUnits),
                el("div", { style: Object.assign({}, st.weekBar, { height: h + "px" }), title: t.date + ": " + t.inputUnits + " 字" }),
                el("div", { style: st.weekL }, t.date.slice(5))
              );
            })
          )
      );
    }

    function DataPanel(props) {
      var s = props.status || {};
      var copied = useState(false);
      var cfg = props.cfg || {};
      var ret = s.retentionDays != null ? s.retentionDays : (cfg.retentionDays != null ? cfg.retentionDays : 90);
      function patchCfg(partial) {
        var base = props.cfg || { enabled: true, paused: false, scope: { mode: "whitelist", rules: [] }, retentionDays: 90 };
        var next = Object.assign({}, base, partial);
        api("applyConfig", { config: next }).then(function (r) { if (r.ok) props.onRefresh(); });
      }
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "数据与隐私"),
        el("div", { style: st.sub }, "所有输入文本经脱敏后仅保存在本机目录（密码框零记录，无任何网络上传）："),
        el("div", { style: st.path }, s.dataDir || "n/a"),
        el("div", { style: st.row },
          el("button", { style: st.btn, onClick: function () { try { navigator.clipboard.writeText(s.dataDir || ""); copied[1](true); setTimeout(function () { copied[1](false); }, 1500); } catch (e) {} } }, copied[0] ? "已复制" : "复制路径"),
          el("span", { style: st.sub }, "数据库 " + kb(s.dbSizeBytes) + " KB"),
          el("select", { style: Object.assign({}, st.input, { minWidth: 0 }), value: String(ret), onChange: function (e) { patchCfg({ retentionDays: Number(e.target.value) }); } },
            [7, 30, 90, 365, 0].map(function (d) { return el("option", { value: String(d), key: String(d) }, d === 0 ? "永久保留" : "保留 " + d + " 天"); })
          ),
          el("button", { style: st.btn, onClick: function () { if (window.confirm("立即清理超过保留期的历史数据？")) api("maintenance", {}).then(function (r) { if (r.ok) props.onRefresh(); }); } }, "立即清理过期")
        ),
        el("div", { style: Object.assign({}, st.row, { marginTop: 8 }) },
          el("button", { style: st.btn, onClick: function () { if (window.confirm("清除今天的全部记录？不可恢复。")) api("clear", { date: todayKey() }).then(function (r) { if (r.ok) props.onRefresh(); }); } }, "清除今日记录"),
          el("button", { style: Object.assign({}, st.btn, { borderColor: "#e0675a", color: "#e0675a" }), onClick: function () { if (window.confirm("清除全部历史记录（应用清单与设置保留）？此操作不可恢复！")) api("clear", {}).then(function (r) { if (r.ok) props.onRefresh(); }); } }, "清除全部记录")
        )
      );
    }

    function mm(ms) { return Math.round((ms || 0) / 60000 * 10) / 10; }
    var USAGE_COLORS = ["#5a8cff", "#4caf50", "#e0a24a", "#9c6ade", "#33b5c8", "#c884a8", "#e0675a", "#8a94a6"];
    function UsageCard(props) {
      var u = props.status && props.status.usageToday;
      if (!u) return null;
      var apps = (u.apps || []).slice(0, 8);
      var totalActive = (u.foregroundActiveMs || 0);
      var totalFg = (u.foregroundMs || 0);
      var shownActive = apps.reduce(function (s, a) { return s + (a.foregroundActiveMs || 0); }, 0);
      var shownFg = apps.reduce(function (s, a) { return s + (a.foregroundMs || 0); }, 0);
      var restActive = Math.max(0, totalActive - shownActive);
      var restFg = Math.max(0, totalFg - shownFg);
      var segments = apps.map(function (a, i) {
        return { name: a.name || a.appKey, ms: a.foregroundActiveMs || 0, fgMs: a.foregroundMs || 0, color: USAGE_COLORS[i % USAGE_COLORS.length] };
      });
      if (restActive > 1000) segments.push({ name: "其他", ms: restActive, fgMs: restFg, color: "#8a94a6" });
      var total = totalActive || 1;
      var acc = 0;
      var pieStops = segments.map(function (s) {
        var from = acc;
        acc += s.ms / total * 100;
        return s.color + " " + from.toFixed(2) + "% " + acc.toFixed(2) + "%";
      });
      var pie = "conic-gradient(" + pieStops.join(", ") + ")";
      return el("div", { style: st.card },
        el("div", { style: st.sec }, "软件使用时长（今日）"),
        el("div", { style: st.sub }, "前台 " + mm(u.foregroundMs) + " 分钟 · 前台活跃 " + mm(u.foregroundActiveMs) + " 分钟 · 强交互 " + mm(u.strongMs) + " 分钟 · 未知缺口 " + mm(u.unknownMs) + " 分钟（前台活跃为前台且非 AFK 的估算，不等同于工作产出）"),
        el("div", { style: { display: "flex", gap: 24, alignItems: "center", flexWrap: "wrap", marginTop: 10 } },
          el("div", { style: { flex: "0 0 auto" } },
            el("div", { title: "前台活跃占比", style: { width: 130, height: 130, borderRadius: "50%", background: pie } })
          ),
          el("div", { style: { flex: "1 1 340px", minWidth: 280 } },
            segments.map(function (s) {
              var pct = Math.round(s.ms / total * 1000) / 10;
              return el("div", { key: s.name, style: { display: "flex", alignItems: "center", gap: 8, padding: "4px 0", fontSize: "0.82em", borderBottom: "1px solid rgba(128,128,128,.1)" } },
                el("span", { style: { width: 10, height: 10, borderRadius: "50%", background: s.color, flex: "0 0 auto" } }),
                el("span", { style: { flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, s.name),
                el("span", { style: { marginLeft: "auto", whiteSpace: "nowrap", opacity: 0.85 } }, pct + "%"),
                el("span", { style: { whiteSpace: "nowrap", opacity: 0.65 } }, "活跃 " + mm(s.ms) + " 分钟 · 前台 " + mm(s.fgMs) + " 分钟")
              );
            })
          )
        )
      );
    }

    var SIT_COLORS = { running: "#4caf50", "keys-only": "#5a8cff", paused: "#e0a24a", protected: "#e0a24a", excluded: "#9e9e9e", idle: "#9e9e9e", degraded: "#e0675a", faulted: "#e0675a" };
    var SIT_LABELS = { running: "正常", "keys-only": "仅按键", paused: "已暂停", protected: "隐私保护", excluded: "已排除", idle: "空闲", degraded: "降级", faulted: "故障" };
    function SituationCard(props) {
      var sit = props.sit;
      if (!sit) return null;
      var cur = sit.current || {};
      var buckets = (sit.buckets || []).slice(-360);
      var maxUnits = 1, maxKeys = 1;
      buckets.forEach(function (b) { if (b.inputUnits > maxUnits) maxUnits = b.inputUnits; if (b.keyCount > maxKeys) maxKeys = b.keyCount; });
      function bars(kind) {
        return el("div", { style: { display: "flex", gap: 1, alignItems: "flex-end", height: 40, marginTop: 4, overflow: "hidden" } },
          buckets.map(function (b) {
            var v = kind === "units" ? b.inputUnits : b.keyCount;
            var mx = kind === "units" ? maxUnits : maxKeys;
            return el("div", { key: b.startUtcMs, title: kind === "units" ? (b.inputUnits + " 输入单位") : (b.keyCount + " 键"), style: { flex: "0 0 2px", height: Math.max(2, Math.round(v / mx * 38)), background: kind === "units" ? "rgba(76,175,80,.75)" : "rgba(90,140,255,.75)", borderRadius: 1 } });
          })
        );
      }
      var winStart = sit.window ? sit.window.startUtcMs : Date.now() - 3600000;
      var winEnd = sit.window ? sit.window.endUtcMs : Date.now();
      var span = Math.max(1, winEnd - winStart);
      function stateStrip() {
        var segs = (sit.stateSegments || []).slice(-40);
        return el("div", { style: { display: "flex", gap: 1, height: 14, marginTop: 6, borderRadius: 4, overflow: "hidden" } },
          segs.map(function (s, i) {
            var end = i + 1 < segs.length ? segs[i + 1].startUtcMs : winEnd;
            var w = Math.max(2, Math.round((end - s.startUtcMs) / span * 1000) / 10);
            return el("div", { key: s.startUtcMs, title: SIT_LABELS[s.state] + " (" + (s.reasonCode || "") + ")", style: { flex: "0 0 " + w + "%", background: SIT_COLORS[s.state] || "#9e9e9e" } });
          })
        );
      }
      function appChips() {
        var segs = (sit.appSegments || []).slice(-8).reverse();
        return el("div", { style: Object.assign({}, st.row, { marginTop: 6 }) },
          segs.map(function (s) {
            var color = s.captureMode === "keys-only" ? "#5a8cff" : (s.captureMode === "excluded" ? "#9e9e9e" : "#4caf50");
            return el("span", { key: s.startUtcMs + (s.appKey || "gap"), style: { fontSize: "0.75em", padding: "2px 8px", borderRadius: 10, border: "1px solid " + color, color: color, whiteSpace: "nowrap" } }, (s.appName || "缺口"));
          })
        );
      }
      var h = sit.health || {};
      var stateColor = SIT_COLORS[cur.state] || "#9e9e9e";
      return el("div", { style: st.card },
        el("div", { style: st.row },
          el("span", { style: st.sec }, "实时态势"),
          el("span", { style: Object.assign({}, st.badge, { border: "1px solid " + stateColor, color: stateColor }) }, SIT_LABELS[cur.state] || cur.state),
          el("span", { style: st.sub }, (cur.appName ? cur.appName : "隐私保护中") + (cur.reasonCode ? " · " + cur.reasonCode : ""))
        ),
        el("div", { style: st.sub }, "最近 30 分钟（5 秒桶）· 输入单位"),
        bars("units"),
        el("div", { style: Object.assign({}, st.sub, { marginTop: 6 }) }, "按键"),
        bars("keys"),
        el("div", { style: Object.assign({}, st.sub, { marginTop: 6 }) }, "采集状态轨（60 分钟）"),
        stateStrip(),
        el("div", { style: Object.assign({}, st.sub, { marginTop: 6 }) }, "前台应用（近段）"),
        appChips(),
        el("div", { style: Object.assign({}, st.sub, { marginTop: 8 }) },
          "Hook " + (h.hook || "?") + " · UIA " + (h.uia || "?") + " · 密码门 " + (h.passwordGate || "?") +
          " · DB " + (h.database || "?") + " · 队列 " + (h.queueDepth || 0) + "/" + (h.queueCapacity || "?") +
          " · 重启 " + (h.restartCount || 0) + " · 缺口 " + (h.gapCount || 0))
      );
    }

    function StatusBanner(props) {
      var authorized = !props.cfg || props.cfg.authorized !== false;
      if (!authorized) {
        return el("div", { style: Object.assign({}, st.card, { border: "1px solid #e0a24a" }) },
          el("div", { style: Object.assign({}, st.sec, { color: "#e0a24a" }) }, "首次使用授权"),
          el("div", { style: Object.assign({}, st.sub, { lineHeight: 1.9 }) },
            "本插件通过全局键盘钩子统计按键，并通过 UIA 读取焦点控件文本（密码框 fail-closed 一律排除，敏感信息落盘前脱敏，数据仅存本机、零网络上传；当前为明文存储，未加密）。" ,
            el("br"),
            "请先在下方「记录范围」勾选要记录的应用，然后点击「开始采集」。可随时暂停、清除或卸载。"),
          el("div", { style: Object.assign({}, st.row, { marginTop: 10 }) },
            el("button", { style: st.btnOn, onClick: function () { props.onAuthorize && props.onAuthorize(); } }, "我已阅读并同意，开始采集"),
            el("span", { style: st.sub }, "详情见 PRIVACY.md / 数据与隐私卡片")
          )
        );
      }
      return el("div", { style: st.card },
        el("div", { style: st.row },
          el("span", { style: st.sec }, "采集状态"),
          el("span", { style: st.badge }, props.st ? (props.st.state || "?") : "加载中"),
          props.st && props.st.paused ? el("span", { style: st.badge }, "已暂停") : null
        ),
        el("div", { style: Object.assign({}, st.sub, { marginTop: 6, lineHeight: 1.8 }) },
          "钩子: " + (props.st ? (props.st.hookActive ? "active" : "inactive") : "?") +
          " · UIA: " + (props.st ? (props.st.uiaOnline ? "online" : "offline") : "?") +
          " · 密码门: " + (props.st ? (props.st.gate || "?") : "?") +
          " · 最近采集: " + (props.lastCap ? new Date(props.lastCap).toLocaleTimeString() : "—"),
          el("br"),
          "当前前台: " + (props.st && props.st.foreground && props.st.foreground.path ? props.st.foreground.path : "n/a")
        ),
        props.unsup ? el("div", { style: Object.assign({}, st.warn, { marginTop: 6, whiteSpace: "normal" }) }, props.unsup) : null,
        el("div", { style: Object.assign({}, st.row, { marginTop: 10 }) },
          el("button", { style: st.btn, onClick: function () { api("pause").then(props.onRefresh) } }, "暂停记录"),
          el("button", { style: st.btn, onClick: function () { api("resume").then(props.onRefresh) } }, "恢复记录"),
          el("select", { style: Object.assign({}, st.input, { minWidth: 0 }), value: props.hotkey || "none", onChange: function (e) { props.onHotkeyChange && props.onHotkeyChange(e.target.value); } },
            el("option", { value: "none" }, "快捷键: 未绑定"),
            el("option", { value: "ctrl-alt-shift-p" }, "Ctrl+Alt+Shift+P 暂停/恢复"),
            el("option", { value: "ctrl-alt-shift-l" }, "Ctrl+Alt+Shift+L 暂停/恢复")
          ),
          el("button", { style: st.btn, onClick: props.onRefresh }, "刷新数据")
        )
      );
    }

    function ScopePanel(props) {
      var cfg = props.cfg;
      var apps = props.apps || [];
      var mode = cfg && cfg.scope ? cfg.scope.mode : "whitelist";
      var rules = cfg && cfg.scope ? (cfg.scope.rules || []) : [];
      var manual = useState("");
      function toggleApp(app) {
        var next = rules.filter(function (r) { return !(r.matchType === "process" && r.pattern.toLowerCase() === String(app.processName).toLowerCase()); });
        if (!app.selected) next.push({ id: "app-" + Date.now(), matchType: "process", pattern: app.processName, action: mode === "whitelist" ? "allow" : "deny" });
        props.onChange({ scope: { mode: mode, rules: next } });
      }
      function setMode(m) { props.onChange({ scope: { mode: m, rules: rules } }); }
      function addManual() {
        var name = String(manual[0] || "").trim();
        if (!name) return;
        var exists = rules.some(function (r) { return r.matchType === "process" && r.pattern.toLowerCase() === name.toLowerCase(); });
        if (exists) return;
        manual[1]("");
        props.onChange({ scope: { mode: mode, rules: rules.concat([{ id: "app-" + Date.now(), matchType: "process", pattern: name, action: mode === "whitelist" ? "allow" : "deny" }]) } });
      }
      return el("div", { style: st.card },
        el("div", { style: st.row },
          el("span", { style: st.sec }, "记录范围（勾选式）"),
          el("button", { style: mode === "whitelist" ? st.btnOn : st.btn, onClick: function () { setMode("whitelist"); } }, "白名单：仅记录勾选"),
          el("button", { style: mode === "blacklist" ? st.btnOn : st.btn, onClick: function () { setMode("blacklist"); } }, "黑名单：除勾选外全部")
        ),
        el("div", { style: Object.assign({}, st.sub, { marginTop: 6 }) },
          mode === "whitelist" ? "当前只记录下方勾选的应用（密码框始终排除）。" : "当前记录全部应用，除下方勾选的以外（密码框始终排除）。"
        ),
        el("div", { style: { marginTop: 8 } },
          apps.length === 0 ? el("div", { style: st.sub }, "暂无已发现应用——在你使用过的应用里输入一次后会出现。") :
            apps.map(function (app) {
              return el("div", { key: app.appKey, style: st.appRow },
                el("input", { type: "checkbox", style: st.check, checked: Boolean(app.selected), onChange: function () { toggleApp(app); } }),
                el("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "0.88em" } }, app.processName),
                el("span", { style: st.sub }, app.friendlyName && app.friendlyName !== app.processName ? app.friendlyName : ""),
                el("span", { style: st.sub }, "按键 " + (app.keysToday || 0) + (app.keysOnlyToday ? "（仅按键 " + app.keysOnlyToday + "）" : "") + " · 文本 " + (app.textsToday || 0) + " 条"),
                app.textUnsupportedReason ? el("span", { style: st.warn }, "文本采集不受支持（MMUI/TSF 封闭渲染）") : null
              );
            })
        ),
        el("div", { style: Object.assign({}, st.row, { marginTop: 10 }) },
          el("input", { style: st.input, placeholder: "手动添加进程名，如 notepad.exe", value: manual[0], onChange: function (e) { manual[1](e.target.value); } }),
          el("button", { style: st.btn, onClick: addManual }, "添加")
        )
      );
    }

    function Panel() {
      var status = useState(null);
      var cfg = useState(null);
      var apps = useState([]);
      var day = useState(null);
      var report = useState(null);
      var ana = useState(null);
      var err = useState(null);

      var refresh = useCallback(function () {
        api("status").then(function (r) { if (r.ok) status[1](r.result); }).catch(function () {});
        api("getConfig").then(function (r) { if (r.ok && r.result && r.result.config) cfg[1](r.result.config); }).catch(function () {});
        api("appsList").then(function (r) { if (r.ok && r.result && Array.isArray(r.result.apps)) { apps[1](r.result.apps); lastCap[1](r.result.lastCaptureAt || null); } }).catch(function () {});
        api("situation", { cursor: 0, windowMinutes: 60 }).then(function (r) { if (r.ok && r.result && r.result.situation) sit[1](r.result.situation); }).catch(function () {});
        api("dayStats").then(function (r) { if (r.ok && r.result && r.result.stats) day[1](r.result.stats); }).catch(function () {});
        api("weekReport").then(function (r) { if (r.ok && r.result && r.result.report) report[1](r.result.report); }).catch(function () {});
        api("runAnalysis").then(function (r) { if (r.ok && r.result && r.result.analysis) ana[1](r.result.analysis); }).catch(function () {});
      }, []);

      useEffect(function () { refresh(); }, [refresh]);
      useEffect(function () {
        var iv = setInterval(function () {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
          api("situation", { cursor: 0, windowMinutes: 60 }).then(function (r) { if (r.ok && r.result && r.result.situation) sit[1](r.result.situation); }).catch(function () {});
        }, 5000);
        return function () { clearInterval(iv); };
      }, []);

      function save(nextCfg) {
        api("applyConfig", { config: nextCfg }).then(function (r) {
          if (r.ok) { cfg[1](r.result.config); err[1](null); refresh(); }
          else err[1]("保存失败: " + (r.result && r.result.error || r.error || "unknown"));
        }).catch(function (e) { err[1]("保存失败: " + String(e)); });
      }
      function patch(partial) {
        var base = cfg[0] || { enabled: true, paused: false, scope: { mode: "whitelist", rules: [] } };
        var next = Object.assign({}, base, partial);
        if (partial.scope) next.scope = Object.assign({}, base.scope || {}, partial.scope);
        save(next);
      }
      var lastCap = useState(null);
      var sit = useState(null);
      var unsupNote = null;
      if (status[0] && status[0].foreground && status[0].foreground.appKey && apps[0]) {
        var fgRow = apps[0].find(function (a) { return a.appKey === status[0].foreground.appKey; });
        if (fgRow && fgRow.textUnsupportedReason) unsupNote = "当前前台应用 " + fgRow.processName + " 文本采集不受支持（" + fgRow.textUnsupportedReason + "：MMUI/TSF 封闭渲染），仅统计按键。";
      }

      return el("div", { style: st.root },
        err[0] ? el("div", { style: st.err }, err[0]) : null,
        el(StatusBanner, { st: status[0], cfg: cfg[0], onRefresh: refresh, unsup: unsupNote, lastCap: lastCap[0], hotkey: cfg[0] ? cfg[0].hotkey : "none", onHotkeyChange: function (v) { patch({ hotkey: v }); }, onAuthorize: function () { patch({ authorized: true }); } }),
        el(SituationCard, { sit: sit[0] }),
        el(Overview, { day: day[0], status: status[0] }),
        el(UsageCard, { status: status[0] }),
        el(AppBars, { day: day[0] }),
        el(Heatmap, { day: day[0] }),
        el(Keywords, { ana: ana[0] }),
        el(WeekTrend, { report: report[0] }),
        el(DataPanel, { status: status[0], cfg: cfg[0], onRefresh: refresh }),
        el(ScopePanel, { cfg: cfg[0], apps: apps[0], onChange: patch })
      );
    }

    var inject = ["slots"];
    function apply(ctx) {
      var slots = ctx.get("slots");
      if (slots === undefined) return;
      slots.inject("settings.section", function () {
        return slots.register(
          { name: "settings.section", id: "typing-insight", order: 40, label: "输入记录与统计" },
          function () { return el(Panel, null); }
        );
      });
    }
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  }
});
