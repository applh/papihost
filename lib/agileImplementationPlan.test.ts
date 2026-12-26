import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGILE_SPRINTS,
  AI_STUDIO_PLAYBOOK_RULES,
  ALL_AGILE_STEPS,
  buildFullAgilePlanMarkdown,
  buildStepPromptMarkdown,
  computePlanProgress,
  filterAgileSteps,
  getAgileStepById,
  getAgileStepForPlugin,
  validatePlanIntegrity,
} from './agileImplementationPlan';
import { CORE_RUNTIME_GAPS, MISSING_PLUGINS, computeAllTierReadiness } from './scalingUseCases';

test('agile plan defines 5 sprints and 15 ordered atomic steps with AI Studio playbook rules', () => {
  assert.equal(AGILE_SPRINTS.length, 5);
  assert.equal(ALL_AGILE_STEPS.length, 15);
  assert.ok(AI_STUDIO_PLAYBOOK_RULES.length >= 5);

  const orders = ALL_AGILE_STEPS.map((s) => s.order);
  for (let i = 0; i < orders.length; i++) {
    assert.equal(orders[i], i + 1, 'Step order must be contiguous 1..N');
  }

  for (const step of ALL_AGILE_STEPS) {
    assert.ok(step.aiStudioPrompt.trim().length > 80, `Step ${step.id} needs a concrete AI Studio prompt`);
    assert.ok(step.targetFiles.length >= 2, `Step ${step.id} should specify exact target files`);
    assert.ok(step.acceptanceCriteria.length >= 3, `Step ${step.id} needs acceptance criteria`);
    assert.ok(step.verificationCommand.includes('npm run build'), `Step ${step.id} should verify build`);
  }
});

test('validatePlanIntegrity confirms 100% plugin, core gap, use-case coverage and valid dependency DAG', () => {
  const result = validatePlanIntegrity();
  assert.equal(result.ok, true, `Plan integrity failed:\n${result.errors.join('\n')}`);
  assert.equal(result.errors.length, 0);

  for (const plugin of MISSING_PLUGINS) {
    const step = getAgileStepForPlugin(plugin.slug);
    assert.ok(step, `Missing plugin "${plugin.slug}" must map to an agile step`);
  }
});

test('computePlanProgress matches baseline readiness at 0 steps and reaches 100% across all tiers when complete', () => {
  const baselineFromUseCases = computeAllTierReadiness();
  const emptyProgress = computePlanProgress([]);

  assert.equal(emptyProgress.completedSteps, 0);
  assert.equal(emptyProgress.completionPercent, 0);
  assert.equal(emptyProgress.remainingSteps, ALL_AGILE_STEPS.length);
  assert.equal(emptyProgress.totalMissingPlugins, MISSING_PLUGINS.length);
  assert.equal(emptyProgress.totalCoreGaps, CORE_RUNTIME_GAPS.length);

  for (const tier of emptyProgress.projectedTiers) {
    const expected = baselineFromUseCases.find((b) => b.tierId === tier.tierId);
    assert.ok(expected);
    assert.equal(tier.baselinePercent, expected.readinessPercent);
    assert.equal(tier.projectedPercent, expected.readinessPercent);
  }

  // Completing Sprint 1 (zero-prerequisite plugins) must raise 1-Page readiness to 100%
  const sprint1Progress = computePlanProgress(['S1.1', 'S1.2', 'S1.3']);
  assert.equal(sprint1Progress.completedSteps, 3);
  assert.equal(sprint1Progress.unlockedPluginSlugs.length, 3);
  const tier1AfterS1 = sprint1Progress.projectedTiers.find((t) => t.tierId === '1');
  assert.equal(tier1AfterS1?.projectedPercent, 100);

  // Completing all steps brings every tier to 100% readiness and unlocks all 11 plugins + 6 core gaps
  const fullProgress = computePlanProgress(ALL_AGILE_STEPS.map((s) => s.id));
  assert.equal(fullProgress.completionPercent, 100);
  assert.equal(fullProgress.unlockedPluginSlugs.length, MISSING_PLUGINS.length);
  assert.equal(fullProgress.resolvedCoreGapIds.length, CORE_RUNTIME_GAPS.length);
  for (const tier of fullProgress.projectedTiers) {
    assert.equal(
      tier.projectedPercent,
      100,
      `Tier ${tier.tierId} should reach 100% readiness after completing all agile steps`
    );
  }
});

test('filterAgileSteps accurately filters by sprint, track, priority, and keyword query', () => {
  const coreSteps = filterAgileSteps({ track: 'core_php' });
  assert.equal(coreSteps.length, 3);
  assert.ok(coreSteps.every((s) => s.sprintId === 'sprint-2'));

  const p0Sprint3 = filterAgileSteps({ sprintId: 'sprint-3', priority: 'P0' });
  assert.equal(p0Sprint3.length, 3);

  const searchHits = filterAgileSteps({ query: 'fts5' });
  assert.ok(searchHits.some((s) => s.id === 'S3.2'));

  const byId = getAgileStepById('s4.1');
  assert.equal(byId?.id, 'S4.1');
  assert.deepEqual(byId?.deliversPluginSlugs, ['webapp-auth-gate']);
});

test('markdown exporters produce complete single-step and full-plan documents with AI Studio prompts', () => {
  const step = getAgileStepById('S1.1');
  assert.ok(step);

  const stepMd = buildStepPromptMarkdown(step);
  assert.ok(stepMd.includes('# S1.1:'));
  assert.ok(stepMd.includes('## Ready-to-Paste Google AI Studio Prompt'));
  assert.ok(stepMd.includes('privacy-analytics'));

  const fullMd = buildFullAgilePlanMarkdown();
  assert.ok(fullMd.includes('# Agile Implementation Plan (Optimized for Google AI Studio)'));
  assert.ok(fullMd.includes('Sprint 1'));
  assert.ok(fullMd.includes('Sprint 5'));
  assert.ok(fullMd.includes('S5.3'));
});
