import assert from "node:assert/strict";
import test from "node:test";

import { buildPlanningPrompt, generateCorePlan, parsePlanningOutput, validatePlanningProposal } from "./core-planner.mjs";

test("parsePlanningOutput handles fenced JSON and rejects invalid JSON or forbidden fields", () => {
  const ok = parsePlanningOutput('```json\n{"kind":"clarification","questions":[{"key":"market","question":"目标市场是哪里？"}]}\n```');
  assert.equal(ok.ok, true);
  assert.equal(ok.data.kind, "clarification");

  assert.equal(parsePlanningOutput("not json at all").reason, "invalid_json");
  assert.equal(parsePlanningOutput('{"kind":"proposal","proposal":{"title":"t","description":"d","successCriteria":"s","status":"completed","tasks":[{"title":"a","brief":"b","doneWhen":"c"}]}}').reason, "forbidden_field");
});

test("generateCorePlan returns unavailable without faking a plan when credentials are missing", async () => {
  const res = await generateCorePlan({
    sourceText: "我想用两个月完成一个独立站的上线准备，每周只有20小时。",
    env: {},
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(res.unavailable, true);
  assert.equal(res.reason, "model_unavailable");
});

test("generateCorePlan supports clarification and all three OPC planning scenarios", async () => {
  // Clarification
  const clar = await generateCorePlan({
    sourceText: "帮我做个网站",
    chatFn: async () => ({ text: JSON.stringify({ kind: "clarification", questions: [{ key: "goal", question: "网站的核心用途是什么？" }] }) }),
  });
  assert.equal(clar.ok, true);
  assert.equal(clar.kind, "clarification");
  assert.equal(clar.questions.length, 1);

  const scenarios = [
    "我想用两个月完成一个独立站的上线准备，每周只有20小时。",
    "帮我制定未来30天的产品内容运营计划，每周发布三篇文章。",
    "帮我规划一个月内完成客户管理工具的第一版，从需求整理到上线测试。",
  ];
  for (const sourceText of scenarios) {
    const res = await generateCorePlan({
      sourceText,
      capabilities: ["desktop-runtime"],
      chatFn: async () => ({
        text: JSON.stringify({
          kind: "proposal",
          proposal: {
            title: sourceText.slice(0, 16),
            description: sourceText,
            successCriteria: "输出可验收的结果清单",
            milestones: [{ title: "第一阶段", order: 1 }],
            tasks: [
              { title: "整理需求与约束", brief: "梳理核心范围", doneWhen: "形成文档", requiredCapabilities: ["desktop-runtime"] },
              { title: "完成验收检查", brief: "核对关键交付", doneWhen: "通过检查清单", dependsOn: [0] },
            ],
          },
        }),
      }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.kind, "proposal");
    assert.equal(res.goalInput.tasks.length, 2);
    assert.deepEqual(res.planningMeta.tasks[0].requiredCapabilities, ["desktop-runtime"]);
  }
});

test("validatePlanningProposal rejects dependency cycles and unknown capabilities", () => {
  const cyc = validatePlanningProposal({
    title: "循环",
    description: "测试",
    successCriteria: "拒绝",
    tasks: [
      { title: "a", brief: "b", doneWhen: "c", dependsOn: [1] },
      { title: "d", brief: "e", doneWhen: "f", dependsOn: [0] },
    ],
  });
  assert.equal(cyc.ok, false);
  assert.equal(cyc.reason, "dependency_cycle");

  const cap = validatePlanningProposal({
    title: "能力",
    description: "测试",
    successCriteria: "拒绝",
    tasks: [{ title: "a", brief: "b", doneWhen: "c", requiredCapabilities: ["nonexistent"] }],
  }, { allowedCapabilities: ["desktop-runtime"] });
  assert.equal(cap.ok, false);
  assert.equal(cap.reason, "unknown_capability");
});

test("SYSTEM_PROMPT example passes schema and task reference validation", () => {
  const [sys] = buildPlanningPrompt({ sourceText: "测试" });
  const match = sys.content.match(/2\) 若信息足够，输出：(\{.*\})/);
  assert.ok(match, "proposal example present in SYSTEM_PROMPT");
  const parsed = parsePlanningOutput(match[1]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.kind, "proposal");
  const checked = validatePlanningProposal(parsed.data.proposal, { allowedCapabilities: ["desktop-runtime"] });
  assert.equal(checked.ok, true);
});

test("unknown bot:<id> capability is rejected even when registry list is empty", async () => {
  const res = await generateCorePlan({
    sourceText: "帮我安排任务",
    capabilities: [],
    chatFn: async () => ({
      text: JSON.stringify({
        kind: "proposal",
        proposal: {
          title: "测试",
          description: "引用不存在的 Bot",
          successCriteria: "应被拒绝",
          tasks: [{ title: "t1", brief: "b1", doneWhen: "d1", requiredCapabilities: ["bot:missing-123"] }],
        },
      }),
    }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "unknown_capability");
});
