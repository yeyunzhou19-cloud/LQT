# 任务验收微调实验

使用 HuggingFaceTB/SmolLM2-135M-Instruct。仅离线实验，未接入业务。将模型仓库版本 12fd25f77366fa6b3b4b768ec3050bf629380bac 的 config.json、tokenizer.json、model.safetensors 放在当前目录。运行环境 Python 3.12、torch 2.7.1 CPU、transformers 4.52.4。执行 python trial.py 会重新生成 adapter.json。

冻结主干，用 576 参数调整最后位置 Yes 和 No 的输出分差。加载 adapter.json 的 weight 作为向量 w，使用原始 Yes 减 No 的 logit 差加上最后隐藏状态与 w 的内积，大于零为通过。仅供二分类，不能单独生成文本。

每组结果依次为原模型、微调、全拒绝。训练和留出各 24 条合成样本，按模板切分，同样的八组字段组合重复出现。未测试新的业务规则或真实用户数据。留出集仅 3 个正例，微调识别 1 个，另有 1 个错误通过。结构化字段应优先用确定性规则判断。不要据此自动交付或扣款。
