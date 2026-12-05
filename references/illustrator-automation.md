# Illustrator 自动化实战要点（Windows / COM）

本技能用 pywin32 COM 驱动 Illustrator，所有对象级修改在 JSX 内完成。以下均为实战验证过的硬约束，违反会崩溃或产出错误文件。

## 1. COM 连接与交互级别

```python
import pythoncom, win32com.client
pythoncom.CoInitialize()
app = win32com.client.Dispatch("Illustrator.Application")
app.UserInteractionLevel = 2   # aiDisplayNone：抑制大部分弹窗
```

- 用 `app.DoJavaScript(jsx_string)` 执行脚本，**不要**用 `DoJavaScriptFile`（路径/编码问题多）。
- 取 Illustrator 进程 PID 用 `tasklist /FI "IMAGENAME eq Illustrator.exe" /FO CSV /NH`（GBK 解码）；`app.hWnd` 不存在。

## 2. 中文 / 非 ASCII 致命坑

- **JSX 字符串里的中文文件名会让 Illustrator 崩溃**（RPC 断开）。对策：保存一律用 ASCII 临时名（`_tmp_coded.ai` / `_tmp_coded_outlined.pdf`），`doc.Close(2)` 之后再用 `os.rename` 改成中文交付名。
- 传给 `DoJavaScript` 的 JSX 源码里所有非 ASCII 字符转成 `\uXXXX` 转义：
  ```python
  "".join(ch if ord(ch) < 128 else "\\u%04x" % ord(ch) for ch in jsx)
  ```
- JSX 里 `new File(path)` 的路径用**正斜杠**（Windows 反斜杠在 JS 字符串里是转义符）。替换占位符时 `v.replace("\\", "/")`。
- **所有路径必须绝对**（`os.path.abspath`）：输入、outdir、workdir、JSX 保存路径。相对路径会被 Illustrator 按自身当前目录（常为源文件目录）解析，触发「存储为」对话框甚至存错位置/覆盖源文件。

## 3. 保存选项必须在 JSX 内创建

`win32com.client.Dispatch("Illustrator.PDFSaveOptions")` / `IllustratorSaveOptions` 会报 "unspecified error"。把 `new PDFSaveOptions()` / `new IllustratorSaveOptions()` 写在 JSX 里，用 `trySet` 逐项设置（个别属性 ERR 无害）。

- **save_ai.jsx**：`embedLinkedFiles=true`、`PDFCompatible=true`。**绝不**设 `saveMultipleArtboards` / `artboardRange`——会把 100 画板拆成 100 个 `_tmp-NN.ai` 临时文件。
- **save_pdf.jsx**：`saveMultipleArtboards=true` + `artboardRange="1-N"`；`trimMarks/registrationMarks/colorBars/pageInformation/generateThumbnails/viewAfterSaving=false`。`pageMarksType`、`compatibility` 两项可能 ERR，无害。
- AI 模式顺序：**先存可编辑 `.ai`** → `outline.jsx` 转曲 → 再导 `_转曲.pdf`（保留 `.ai` 文本可编辑）。PDF 模式只导 `.pdf`。
- **不要删画板**（`artboard.remove()`）：会触发「存储为」对话框。试跑 `--limit` 时 JSX 只循环前 `min(画板数, 码值数)` 个铺码/缩放，多余画板保持原样。

## 4. PDF 导入静默处理（核心难点）

`app.Open(pdf)` 会弹「PDF 导入」对话框。必须后台线程自动处理，**不能让用户点击**。

### 范围模式 vs 全部模式（决定可否编辑）
- 选「全部」→ 每页变成**链接 PlacedItem**（`placed:100, pathItems:0`），不可编辑，铺码失败。
- 选「范围」并输入 `1-N` → 每页变成**原生可编辑路径**（`pathItems:16608, placed:0`）。**必须用范围模式**。

### 对话框是 Adobe 自绘 UI（DroverLord）
- 子 `Edit` 控件是空代理：`WM_SETTEXT` 无效、读回空文本。输入范围必须**逐字符 `WM_CHAR`**。
- 点击用 `PostMessage WM_LBUTTONDOWN/UP`，坐标相对窗口左上角；目标取包含该点的最深子窗口。
- 实测坐标（Illustrator 2024 中文版、100% DPI）：范围输入框 `(130,283)`，确定按钮 `(208,462)`。**换版本/DPI 需重新探针**（见 probe_dialog.py 思路：PrintWindow 截图 + EnumChildWindows 列结构）。

### watcher 线程逻辑（会话级，覆盖打开→保存全程）
```
pid = illustrator_pid()
known = 启动前已存在的该 PID 窗口集合
save_paths = 预期保存的绝对路径队列（AI:[_tmp_coded.ai,_tmp_outlined.pdf] / PDF:[_tmp_coded.pdf]）
循环 EnumWindows 找该 PID 的新可见 #32770 窗口：
  标题含 "PDF"        → 点范围框(130,283) → EM_SETSEL 全选 → WM_CHAR 逐字 "1-N" → 点确定(208,462)
  标题含 存储为/Save 且有「保存」键+文件名框 → WM_SETTEXT 写入 save_paths.pop(0) 绝对路径 → 点保存
                        （无预期路径则点取消，防覆盖源文件；报错弹窗无保存键→走通用确认）
  其它               → 点 确定/OK/继续/是/Yes（字体/链接/色彩/警告等确认）
doc.Close 后 stop.set() 结束线程（异常退出时 daemon 线程随进程结束）
```
- **务必忽略「进度」对话框**：它也是 #32770 但无上述按钮/标题特征，通用确认匹配不到键即跳过。
- **范围输入必须等对话框就绪**：对话框刚弹出时控件还没就绪，点范围框 + 逐字输入会整段丢失，Illustrator 按默认只导入第 1 页（表现为画板数=1、recolor 只改到 8 条，被 gate 拦下）。节奏：出现后等 1.0s、点击范围框后 0.6s、逐字符间隔 0.05s、输完再等 0.6s 才点确定。
- **导入后必须校验画板数**：stamp.py 打开后断言 `Artboards.Count == 页数`，不符就 `doc.Close(2)` 并重开（最多 3 次），避免静默只导入一页。
- 存储为的文件名框是标准 Win32 Edit，`WM_SETTEXT` 有效（与 PDF 导入的 DroverLord 代理不同）；写**完整绝对路径**可让对话框跳转目录。
- 进程开头 `ctypes.windll.shcore.SetProcessDpiAwareness(2)`（失败回退 `SetProcessDPIAware`），否则坐标/截图受 DPI 缩放错乱。
- 截图诊断用 `PrintWindow(hwnd, hdc, 2)`，不要截前台（会截到别的窗口）。

## 5. 删除裁切标记 / 黑框（JSX 内）

用 `doc.compoundPathItems` 与 `doc.pathItems` 两个循环，`try/catch` 包裹每项，条件：`stroked && !filled && !clipping` 且几何匹配：
- **裁切标记**：包围盒跨度 > 原画板宽高的 90%（`spansFull`，阈值由 JSX 读 `orig[0]` 动态算）。
- **黑色裁切框**：包围盒 ≈ 未出血尺寸（如 V3 105×160mm，容差 1.5pt）。注意有的页有 2~3 个框，gate 要按输入 PDF 实际框数动态算。

先收集到 `toDelete` 再统一 `remove()`，避免遍历中修改集合。本管线此法稳定（与「PDF 内容流手术」方案不同，二者皆可）。

## 6. 画板resize与画码

- 读各画板原 `artboardRect`，按中心缩放到目标尺寸：`[cx-W/2, cy+H/2, cx+W/2, cy-H/2]`。
- 画码：`doc.pathItems.rectangle(B+topOff, L+lefts[p], widths[p], barH)`，`stroked=false, filled=true`，`CMYKColor` black=bit?100:0。L/B 取 resize 后画板左/底。
- **禁叠印**：画完设 `rect.overprint=false`（挖空覆盖）。否则码条与底部富黑/叠印背景混色，扫码失效。
- 试跑保护：`n=min(画板数, codes.length)`，resize/画码循环只到 n，避免在多余画板画 undefined 码。

## 7. 交付 gate（必须）

JSX 返回 `deletedMarks=N;artboards=N;codes=...`。Python 侧：
- 期望码值表按规则生成，逐页比对。
- 期望删除数 = `2*页数 + 输入PDF黑框数`（黑框用 pymupdf 数：`type=="s"`、宽≈未出血宽、高≈未出血高、`len(items)==8` 的描边矩形）。
- 不符 → `doc.Close(2)` 并报错终止，不产出。
- recolor 模式额外断言：`recolored == 页数*槽数` 且 `drawn == 0`（缺槽位就报错，不允许"改一半画一半"）。

## 7.1 源文件已带完整码带：只改色，不重画

给过来的文件常常**已经带黑白码结构，只是码值不对**。此时新画矩形会与原有码条叠成双层对象（结构审计里表现为「覆盖源码条」>0），并且旧码条可能露在出血边里。正确做法是 `recolor_codes.jsx`：按几何（条高≈`barH`、贴画板底、宽≈槽宽）找到现有 `PathItems`，只改 `fillColor`（K100/K0）、`stroked=false`、`overprint=false`，顺手把几何吸附到模版值。

- 模式自动判定：源首页底部存在「条高≈模版条高 + 贴页底 + 按 x 分组正好等于槽数」的填充对象 → `recolor`；否则 → `draw`。`--mode recolor|draw` 可强制，源没有完整码带却要求 recolor 直接报错终止。
- **满宽出血边条**：有些源文件的码带在出血版里是**整页宽**的（最左/最右两条直接顶到页边，如 0–6.76mm 与 34.24–41.00mm），而 catalog 的出血几何是「未出血几何整体平移 3mm」（边条变成 3.0–6.76 / 34.24–38.0）。用 catalog 几何去改色会漏掉页边那截旧码。stamp.py 会量出源码带几何并与模版比对，偏差 >0.05mm 时报错；确认源文件的码带才是正确几何就加 `--band-source`（实测几何同时用于 JSX、verify 像素解码与 audit）。
- 页面归属用画板矩形反查（`pageOf(left, bottom)`，容差 0.3mm），因为导入后画板是横向排开的，不能按 path 顺序推断页号。
- **源码带可能是「出血几何被未出血页面裁切」**：有的文件页面是未出血尺寸，但码条仍是出血几何（条高 = 模版条高 + 3mm，左右与底部各外扩 3mm，超出部分被页边裁掉），可见部分与未出血槽位完全一致。按「条高≈模版条高 + 贴页底」匹配会一条都找不到，recolor 退化成补画并被 gate 拦下。`recolor_codes.jsx` 因此改成**按槽位可见矩形匹配**：把路径包围盒与画板矩形求交，交集等于槽位矩形（容差 0.3mm）即命中，命中后吸附到模版几何（把出血外扩裁掉，可见结果不变）。候选条高放宽到 `[barH-0.3mm, barH+4mm]`。

## 7.2 相邻黑条的白缝（AI 放大可见）

源文件里相邻两条黑条常常差 0.0004mm 级缝隙（如 30.6398+3.6001=34.2399 对 34.2403），AI 导出时取整到 4 位小数后缝隙仍在，放大就看到一条白细线；几何吸附到模版值**并不能**消除它。

对策：相邻两条都是黑条时，把左边那条向右**搭接 0.02mm**（`a.width = (b.geometricBounds[0] - left) + SEAM`）。同色重叠不可见，缝隙归零。两个 JSX（draw / recolor）都做这一步，报告 `seamsClosed=N`。

验证用矢量层（`verify.band_check`）：相邻黑条间隙 > 0.0005mm 即判失败。**不要用 300dpi 像素采样判缝**——0.085mm 的像素在边界抗锯齿下会大量误报。

## 7.3 除码条外不得新增对象

stamp.py 保存后做源/出对象对比（`band_inventory`）：
- 码带内的**填充**对象数：recolor 必须与源相同，draw 必须正好多出 `页数*槽数`；
- 整页/裁切尺寸矩形数、图像数：输出不得多于源（防止把背景页、裁切框或别的元素带进来）。

只比这三类，不比原始对象总数——AI 往返会拆合路径（实测同页 15→16、24→21），按总数判会误报。

## 8. 转曲、输出意图与双层校验

- **转曲**：`outline.jsx` 循环 `doc.textFrames[0].createOutline()`（guard 20000，失败回退 `executeMenuCommand("outline")`），返回 `remaining=N`。Python 断言 `remaining=0`，否则终止。源稿若本就无文本则 before=0 属正常。
- **输出意图**：保存后用 `inject_output_intent.py` 从源文件复用 ICC（FOGRA39）注入交付 PDF。PDF 源通常带 OutputIntent 可注入；`.ai` 的 PDF 兼容层常无 OutputIntent → 优雅跳过（打印警告，不致命）。
- **双层校验**（verify.py / stamp.py 自检）：
  - 硬门槛：尺寸/出血态（`catalog_util.size_state`，容差 0.8mm、>3mm 拒绝）、逐槽中心像素解码 mismatch=0、RGB 色偏 casts=0、裁切标记残留=0、无异尺寸页、**每页码条数==模版槽数**、**相邻黑条无白缝**、**除码条外无新增对象**（源/出对比）。像素层等价扫码枪视角，是可靠判据。
  - 结构审计（audit.py，默认参考）：内容流纯 CMYK、叠印 OP、几何±0.05mm、反解码、字体。**对底部含富黑/叠印背景 artwork 的设计（如 V3）会误报**（把背景富黑当码条颜色），故不作硬门槛；干净设计可 `--strict` 提升为硬判。
