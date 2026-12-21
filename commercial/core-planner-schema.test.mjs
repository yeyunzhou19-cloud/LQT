import assert from "node:assert/strict";
import test from "node:test";

import {
  findForbiddenModelField,
  planningOutputSchema,
  toGoalInput,
  validateCapabilityReferences,
  validateTaskReferences,
} from "./core-planner-schema.mjs";

test("planningOutputSchema accepts valid clarification and proposal payloads", () => {
  const clarification = planningOutputSchema.safeParse({
    kind: "clarification",
    questions: [{ key: "target_market", question: "你希望优先面向哪个市场？" }],
  });
  assert.equal(clarification.success, true);

  const proposal = planningOutputSchema.safeParse({
    kind: "proposal",
    proposal: {
      title: "完成独立站上线准备",
      description: "完成定位、商品整理及上线检查",
      successCriteria: "输出可检查的上线准备清单",
      milestones: [{ title: "完成产品定位", order: 1 }],
      tasks: [
        {
          title: "整理目标客户画像",
          brief: "根据产品资料整理客户需求",
          doneWhen: "形成包含客户特征的文档",
          requiredCapabilities: ["desktop-runtime"],
          dependsOn: [],
        },
        {
          title: "准备商品上架资料",
          brief: "整理标题、主图与价格清单",
          doneWhen: "形成完整商品表",
          milestoneIndex: 0,
          dependsOn: [0],
          rationale: "需先明确目标客户画像",
        },
      ],
    },
  });
  assert.equal(proposal.success, true);
  assert.deepEqual(validateTaskReferences(proposal.data.proposal.tasks), { ok: true });
  assert.deepEqual(validateCapabilityReferences(proposal.data.proposal.tasks, ["desktop-runtime"]), { ok: true });
  const adapted = toGoalInput(proposal.data.proposal);
  assert.equal(adapted.goalInput.tasks.length, 2);
  assert.equal("requiredCapabilities" in adapted.goalInput.tasks[0], false);
  assert.deepEqual(adapted.planningMeta.tasks[0].requiredCapabilities, ["desktop-runtime"]);
});

test("strict schema rejects unknown and privileged fields", () => {
  const withUnknown = planningOutputSchema.safeParse({
    kind: "clarification",
    questions: [{ key: "q1", question: "补充目标受众？" }],
    extraField: true,
  });
  assert.equal(withUnknown.success, false);

  const forgedGrant = {
    kind: "proposal",
    proposal: {
      title: "越权测试",
      description: "测试模型伪造字段",
      successCriteria: "被拒绝",
      grantId: "forged-grant",
      tasks: [{ title: "t1", brief: "b1", doneWhen: "d1" }],
    },
  };
  assert.equal(findForbiddenModelField(forgedGrant)?.field, "grantId");
  assert.equal(planningOutputSchema.safeParse(forgedGrant).success, false);

  const forgedStatus = {
    kind: "proposal",
    proposal: {
      title: "伪造完成",
      description: "测试模型伪造状态",
      successCriteria: "被拒绝",
      tasks: [{ title: "t1", brief: "b1", doneWhen: "d1", status: "completed", verified: true }],
    },
  };
  assert.equal(findForbiddenModelField(forgedStatus)?.field, "status");
  assert.equal(planningOutputSchema.safeParse(forgedStatus).success, false);
});

test("validateTaskReferences rejects self-refs, out-of-range refs, and cycles", () => {
  assert.equal(validateTaskReferences([{ title: "a", brief: "b", doneWhen: "c", parentIndex: 0 }]).ok, false);
  assert.equal(validateTaskReferences([{ title: "a", brief: "b", doneWhen: "c", dependsOn: [5] }]).ok, false);
  const cyclic = validateTaskReferences([
    { title: "a", brief: "b", doneWhen: "c", dependsOn: [1] },
    { title: "d", brief: "e", doneWhen: "f", dependsOn: [0] },
  ]);
  assert.equal(cyclic.ok, false);
  assert.equal(cyclic.reason, "dependency_cycle");
});

test("validateCapabilityReferences rejects unknown capability IDs", () => {
  const res = validateCapabilityReferences(
    [{ requiredCapabilities: ["desktop-runtime", "magic-unknown-tool"] }],
    ["desktop-runtime"],
  );
  assert.equal(res.ok, false);
  assert.equal(res.reason, "unknown_capability");
});
