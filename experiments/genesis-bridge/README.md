# Genesis 单向通信实验

测试能否让一个冻结的语言模型读出另一个冻结模型传来的四选一信息。没有用户数据、线上调用或生产集成。两次运行的共同指标一致。第二次补充 predicted_text 和 last_mention 对照。

## 复现

在 Python 3.12 环境安装 torch 2.7.1 CPU、transformers 4.52.4 和 tokenizers 0.21.4。分别从下列 Hugging Face 仓库取 config.json、tokenizer.json 和 model.safetensors。两个权重文件的 SHA256 见 report.json。仅使用本地文件，在本目录执行 python bridge.py，会重新拟合投影并生成 report.json。

- sender/ 使用 EleutherAI/pythia-70m，参考版本 a39f36b100fe8a5377810d56c3f4789b9c53ac42
- 本目录使用 HuggingFaceTB/SmolLM2-135M-Instruct，参考版本 12fd25f77366fa6b3b4b768ec3050bf629380bac

## 设计与限制

桥接器从发送端最后一个位置的 512 维隐藏向量线性回归到接收端 576 维词嵌入。接收端把一个嵌入放进固定提示，只比较四个候选词的输出分数。这是有监督的封闭词表通信实验，无法证明开放语义共享。没有复现 KV 缓存交换或训练基础模型。

每模板四类各六例，仅编号和干扰项变化。前四模板训练，后四模板留出，同一标签集合。by_template 按源码顺序计正确数，每项满分 24。不能将同模板变体视为独立自然样本。

|方法|留出正确数 / 96|
|---|---:|
|no_signal 平均嵌入|24|
|shuffled 模板内固定随机排列投影|16|
|projected 隐藏状态投影|57|
|predicted_text 同一发送特征预测部门名后传递|60|
|last_mention 选择最后出现的部门|72|
|explicit_text 直接提供正确标签，仅用于检查接收端|96|

两条学习路径都在最后出现否定项时只对 7/24。简单规则在该模板全错。向量路径没有显示出优势。2048 字节指发送原始 FP32 状态，若先投影则为 2304 字节。没有测量网络和延迟。建议使用可校验的共享任务状态，明确保留否定约束，证据冲突时暂停派发。需要新增独立盲测模板再验证改进。

## 参考实现（本实验没有移植其代码）

- https://github.com/STUNSLAP/c2c/blob/main/rosetta/model/projector.py
- https://github.com/mliao2710/SelectKV/blob/reproducibility/methods/selectkv_mas.py
- https://github.com/SakanaAI/continuous-thought-machines/blob/main/models/ctm.py
