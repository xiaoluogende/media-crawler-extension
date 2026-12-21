# HLS 回归测试的 fixture

`seg-a.ts` / `seg-b.ts` 是两个独立编码的 1 秒 MPEG-TS 分片（160x120 / 10fps / H.264 + **立体声** AAC）,
各自从 mpegts 的默认时间基（约 1.4s）开始。把它们当作**连续的两个分片**喂给
`Hls._internals.transmuxTs`,第二个的开头就比第一个的结尾早了近 1 秒 —— 这正是真实
流里"源时间戳回跳"的样子,也是触发 `vendor/mcts.js` 负时长 bug 的条件。

**必须是立体声**:`AudioSpecificConfig` 那个 bug 只影响 `channel_config != 1` 的流 ——
原代码对单声道有例外分支,单声道 fixture 触发不了它。

不需要 ffmpeg 就能跑测试;下面只是重新生成用的命令(参数必须保持一致,否则断言里的
时长区间要跟着调):

```sh
gen() {
  ffmpeg -y \
    -f lavfi -i "testsrc2=size=160x120:rate=10" \
    -f lavfi -i "sine=frequency=$2:sample_rate=44100" \
    -f lavfi -i "sine=frequency=$3:sample_rate=44100" \
    -filter_complex "[1:a][2:a]amerge=inputs=2[a]" -map 0:v -map "[a]" \
    -t 1 -c:v libx264 -preset ultrafast -g 10 -crf 40 -pix_fmt yuv420p \
    -c:a aac -b:a 48k -f mpegts "$1"
}
gen seg-a.ts  440  660
gen seg-b.ts  880 1320
```

两个文件内容不同（正弦频率与画面不同）是必须的：把**同一个**分片喂两遍时,mcts 的
`dtsCorrection` 会把回跳吸收掉,复现不出时间轴那个 bug。
