# Third-Party Notices

Media Crawler 包含以下第三方开源软件。分发本扩展时必须保留本文件及各组件的版权声明。

---

## mpegts.js

- **本地文件**：`vendor/mcts.js`（打包为全局变量 `MCTS`）
- **上游**：<https://github.com/xqq/mpegts.js>
- **许可证**：Apache License 2.0
- **版权**：Copyright (C) 2021 magicxqq. All Rights Reserved.
- **上游声明**：

  > Licensed under the Apache License, Version 2.0 (the "License");
  > you may not use this file except in compliance with the License.
  > You may obtain a copy of the License at
  >
  >     http://www.apache.org/licenses/LICENSE-2.0
  >
  > Unless required by applicable law or agreed to in writing, software
  > distributed under the License is distributed on an "AS IS" BASIS,
  > WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  > See the License for the specific language governing permissions and
  > limitations under the License.

- **来源说明**：mpegts.js 基于 [flv.js](https://github.com/bilibili/flv.js)（bilibili，同样 Apache-2.0）。
- **本地改动**：3 处，源码内以 `LOCAL PATCH` 标注：
  - `vendor/mcts.js:1109` — Chrome/桌面分支的 UA 特判改造（原本对所有浏览器都走一条分支）
  - `vendor/mcts.js:5750` — 视频轨源时间戳回跳时 `nextDts < dts` 会算出负时长，改为兜底
  - `vendor/mcts.js:5926` — 音频轨同上

  这些改动仅涉及「写文件」场景的正确性，不影响上游的 MSE 在线播放用途。改动未移除上游版权声明的义务——本文件即用于满足该义务。

---

## MP4Box.js

- **本地文件**：`vendor/mp4box.min.js`（全局变量 `MP4Box`）
- **上游**：<https://github.com/gpac/mp4box.js>（GPAC 项目）
- **许可证**：BSD 3-Clause
- **版权**：Copyright (c) 2012. Telecom ParisTech/TSI/MM/GPAC Cyril Concolato. All rights reserved.
- **上游声明**：

  > Redistribution and use in source and binary forms, with or without
  > modification, are permitted provided that the following conditions are met:
  >
  > - Redistributions of source code must retain the above copyright
  >   notice, this list of conditions and the following disclaimer.
  > - Redistributions in binary form must reproduce the above copyright
  >   notice, this list of conditions and the following disclaimer in the
  >   documentation and/or other materials provided with the distribution.
  > - Neither the name of the copyright holder nor the
  >   names of its contributors may be used to endorse or promote products
  >   derived from this software without specific prior written permission.
  >
  > THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
  > ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
  > WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
  > DISCLAIMED. IN NO EVENT SHALL <COPYRIGHT HOLDER> BE LIABLE FOR ANY
  > DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
  > (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
  > LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
  > ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
  > (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
  > SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

- **本地改动**：无（未修改上游代码）。本扩展只调用其 `createFile()` / `addTrack()` / `addSample()` 等公开 API，并在 `content/muxer.js` 里自行实现渐进式 MP4 写入器。

---

## vendor/zip.js

- **本地文件**：`vendor/zip.js`（全局变量 `ZipWriter`）
- **来源**：本项目自写，非第三方代码。store-only（无压缩）ZIP 写入器，用于打包抖音图文图集。

---

## 备注

- 上游构建产物里的版权头在打包时丢失（`vendor/mcts.js` 与 `vendor/mp4box.min.js` 的文件头均无版权信息），本文件用于补足 Apache-2.0 §4(c) 与 BSD-3-Clause 条款要求的「保留版权声明」义务。
- 若要升级任一 vendor 文件，请同步核对上游许可证是否变更，并更新本文件。
- 完整许可证文本：
  - Apache-2.0：<http://www.apache.org/licenses/LICENSE-2.0>
  - BSD-3-Clause：见上方 MP4Box.js 段落
