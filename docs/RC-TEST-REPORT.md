# RC 测试报告（typing-insight 1.0.0-rc.1）

生成时间: 2026-08-27 14:50
机器: sushare / Windows
Node: v25.2.1
helper SHA-256: c4883dd56434dbc3a3d5e640aac0ee5ca5812b432aaa66cce34ab667b998241b (32768 字节)
版本: package.json=1.0.0-rc.1, CODE_VERSION=1.0.0-rc.1

## PINYIN
```
PASS ["ou是否"] -> "是否"
PASS ["ng已经w"] -> "已经"
PASS ["wg完成ji"] -> "完成"
PASS ["hou后续d"] -> "后续"
PASS ["de的ji"] -> "的"
PASS ["o"] -> ""
PASS ["w"] -> ""
PASS ["统计 the data"] -> "统计 the data"
PASS ["安装Node"] -> "安装Node"
PASS ["使用 const 定义"] -> "使用 const 定义"
PASS ["don't stop"] -> "don't stop"
PASS ["jie'xia"] -> ""
PASS ["nng"] -> ""
PASS ["hello world"] -> "hello world"
PASS ["myFunc 完成"] -> "myFunc 完成"
PASS ["var1 赋值"] -> "var1 赋值"
PASS ["编写测试用例 module"] -> "编写测试用例 module"
PASS ["接口 document 完成"] -> "接口 document 完成"
PY SANITIZER OK
```

## M0
```
PASS hello.protocol {"protocol":"1.0","codeVersion":"1.0.0-rc.1","instanceId":"f95ca57ad0f3845b4f49f31e64a051c5","version":"0.1.0","pid":32992,"dataDir":"D:\\Doc\\输入记录与分析插件\\plugin\\test-data-m0-1787813440567"}
PASS hello.pid
PASS status.state
PASS status.captureEnabled
PASS status.components
PASS status.contract
PASS shutdown.ok
SMOKE OK
```

## M1
```
PASS hello.protocol
PASS status.state {"pid":0,"path":null,"appKey":null}
PASS status.hookActive
PASS status.fgPid
PASS status.captureEnabled
PASS config.apply.ok
PASS config.get.mode
PASS pause.ok
PASS paused.hookInactive
PASS resume.ok
PASS resumed.hookActive
PASS shutdown.ok
SMOKE-M1 OK
```

## UIA
```
PASS hello.protocol {"protocol":"1.0","instanceId":"c5664ead83f74676","pid":21728,"uia":"uia3"}
PASS watch.start.ok
EVENT COUNTS focus=1 snapshot=1 password=0
FIRST FOCUS: {"pid":1760,"hwnd":0,"windowPid":0,"windowClass":null,"controlId":"uia:d360c229f75ef4cf3e048db7","isPassword":false,"tsUtcMs":1787813445131,"textPattern":"available","textSource":"text"}
FIRST SNAPSHOT: {"v":1,"type":"text.snapshot","instanceId":"c5664ead83f74676","seq":1,"tsUtcMs":1787813445207,"pid":1760,"hwnd":0,"windowPid":0,"controlId":"uia:d360c229f75ef4cf3e048db7","isPassword":false,"textPattern":"text","composition":"unknown","selectionStart":-1,"selectionEnd":-1,"textWindowStart":-1,"text"
PASS focus.events
PASS focus.hasControlId
PASS focus.isPasswordTyped
PASS shutdown.ok
SMOKE-UIA OK
```

## M2
```
PASS hello.codeVersion {"protocol":"1.0","codeVersion":"1.0.0-rc.1","instanceId":"a419fec65030b6d3067aeafc1539b4c2","version":"0.1.0","pid":23056,"dataDir":"D:\\Doc\\输入记录与分析插件\\plugin\\test-data-m2-1787813449775"}
PASS config.apply.ok
PASS status.captureEnabled
PASS status.gate gate=ok
STATUS: {
 "textToday": 30,
 "redactionToday": 3,
 "todayStats": {
  "date": "2026-08-27",
  "inputUnits": 30,
  "keyCount": 0,
  "textRecords": 4,
  "redactionCount": 3,
  "apps": 1
 }
}
PASS shutdown.ok
DB PATH: D:\Doc\输入记录与分析插件\plugin\test-data-m2-1787813449775\days\2026\2026-08-27.sqlite
TEXT RECORDS:
   "更新了" units=3 redacted=0
   "138****5678[已脱敏:手机号]" units=8 redacted=1
   "联系 [已脱敏:邮箱]" units=7 redacted=1
   "身份证 110101********[已脱敏:身份证] 结尾" units=12 redacted=1
PASS db.rowCount rows=4
PASS db.phoneRedacted
PASS db.phoneMask
PASS db.emailRedacted
PASS db.emailMask
PASS db.idRedacted
PASS db.idMask
CATALOG daily_stats: [{"local_date":"2026-08-27","app_key":"sha256:4822ff9acff01bd9338e58cfdf4fbe95","input_units":30,"cjk_chars":27,"latin_words":3,"key_count":0,"active_seconds":0,"text_record_count":4,"redaction_count":3,"keys_only_count":0,"stats_version":1,"updated_at_utc_ms":1787813449963}]
PASS catalog.statsRows
SMOKE-M2 OK
```

## M3
```
PASS hello
PASS config.ok
DAY: {"units":20,"keys":15,"texts":2,"hours":3,"speed":null,"apps":["sha256:59bd7b52d46308b698a24b9271b860bd"]}
PASS day.keyCount keys=15
PASS day.textRecords texts=2
PASS day.units units=20
PASS day.hours hours=3
PASS day.speed speed=null
PASS day.apps apps=1
PASS week.trend
PASS week.totals {"inputUnits":20,"keyCount":15,"textRecords":2}
PASS week.topApps
PASS week.summary
ANALYSIS: {"keywords":[{"word":"视觉","count":1},{"word":"算子","count":1},{"word":"平台","count":1},{"word":"接口","count":1},{"word":"文档","count":1},{"word":"编写","count":1},{"word":"相机","count":1},{"word":"标定","count":1}],"topics":["视觉/算子"],"summary":"视觉算子平台 接口文档 编写。相机标定 参数验证。视觉算子平台 接口文档 编写。相机标定 参数验证。"}
PASS analysis.keywords kw=9
PASS analysis.topics
PASS analysis.summary
PASS analysis.local
EXPORT: {"ok":true,"format":"md","path":"D:\\Doc\\输入记录与分析插件\\plugin\\test-data-1787813450494\\reports\\typing-report-2026-08-27.md","size":989,"sha256":"2ecd642d1d953b8202862ae8334f894956f1d86b2807329a19156cd04a02bb20"}
PASS export.ok
PASS export.fileExists
PASS export.contentHasStats
PASS shutdown.ok
SMOKE-M3 OK
```

## COLD
```
PASS hello.codeVersion
COLD STATUS: {"state":"running","hookActive":true,"uiaOnline":true,"gate":"ok","fg":{"pid":0,"path":null,"appKey":null}}
PASS cold.state
PASS cold.hook
PASS cold.uiaOnline
PASS cold.gateTyped
PASS cold.db db=94552
PASS cold.captureEnabled
PASS pause.ok
PASS paused.hookOff
PASS paused.uiaOff
PASS resume.ok
PASS resumed.uiaBack
PASS resumed.hookBack
PASS shutdown.ok
SMOKE-COLD OK
```

## ACTIVITY
```
PASS open-on-first-tick
PASS switch-closes-A
PASS A-active-12s
PASS B-active-window
PASS B-strong-window
PASS AFK-no-credit
PASS lock-closes
PASS unlock-reopens
PASS gap-row
PASS foreground-policy
PASS excluded-no-row
PASS midnight-split
PASS snapshot-projects
PASS snapshot-no-double
PASS checkpoint-split
PASS flush-closes
PASS state-saved
ACTIVITY OK
```

## CARRY
```
ROW d0f631ca "abc123" units=1
ROW d0f631ca "微信测试" units=4
ROW 9c0abe51 "138****5678[已脱敏:手机号]" units=8
ROW 7c1c97df "联系" units=2
ROW 7c1c97df "[已脱敏:邮箱]" units=5
STATS units=20 records=5
PASS case1.abc123-stored
PASS case1.weixin-exact
PASS case1.no-duplicate
PASS case2.masked-only
PASS case3.email-masked
PASS case3.prev-trimmed
CARRY OK
```

## SCHEMA
```
PASS typing_status
PASS typing_pause
PASS typing_resume
PASS typing_config
PASS typing_clear
PASS typing_usage
PASS typing_today
PASS typing_report
PASS typing_analyze
PASS typing_export
TOOLS: 10
SCHEMA OK
```

## E2E（严格断言）
```
 "phaseA": "ACTIVATE_OK winPid=16564 fgPid=16564",
 "phaseB": "PASTE winPid=16564 fgPid=16564 fgTitle=e2e7-win",
 "keys": 4,
 "texts": 2,
 "samples": [
  "微信测试",
  "abc123"
 ],
 "dbErr": null,
--
 "svcErr": "",
 "eventsA": {
  "counts": {
   "heartbeat": 7,
   "server-cmd": 1,
--
STRICT: PASS strict.abc123-exact | PASS strict.weixin-exact | PASS strict.texts-2 | PASS strict.no-duplicate-carry
EDGE_CHILD_EXIT code=null
```
