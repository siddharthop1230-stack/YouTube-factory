'use strict';

async function runGenerationAndPublish(agent) {
  if (process.env.DEFAULT_PRIVACY_STATUS !== 'private') {
    throw new Error('DEFAULT_PRIVACY_STATUS must be private so the landscape source video is never published');
  }
  if (process.env.SHORT_PRIVACY_STATUS !== 'public') {
    throw new Error('SHORT_PRIVACY_STATUS must be public for this workflow');
  }

  const unresolvedUploads = await agent.db.getAllRows(
    `SELECT id FROM publish_schedule
     WHERE status IN ('uploading', 'reconciliation_required')`
  );
  if (unresolvedUploads.length > 0) {
    throw new Error('Resolve the previous YouTube upload before starting another public publish run');
  }

  const recentRuns = await agent.db.getAllRows(
    `SELECT id FROM generation_jobs
     WHERE source = ? AND created_at >= datetime('now', '-24 hours')`,
    ['scheduler']
  );
  if (recentRuns.length > 0) {
    throw new Error('The autopilot already started a generation job in the last 24 hours');
  }

  const job = await agent.startGenerationJob({
    topic: process.env.AUTOMATION_TOPIC?.trim() || null,
    style: process.env.AUTOMATION_STYLE || null,
    length: process.env.AUTOMATION_LENGTH || 'short',
    source: 'scheduler'
  });
  const completed = await agent.waitForGenerationJob(job.id);
  if (completed.status !== 'completed' || !completed.productionId) {
    throw new Error(`Video generation did not complete successfully (status: ${completed.status})`);
  }

  const [draft] = await agent.shorts.propose(completed.productionId, { count: 1 });
  if (!draft) throw new Error('The source video did not produce a Short draft');
  const rendered = await agent.shorts.render(completed.productionId, draft.id);
  if (rendered.status !== 'rendered') throw new Error('The vertical Short did not render successfully');

  const approved = await agent.shorts.approve(completed.productionId, rendered.id, {
    confirmed: true,
    privacyStatus: process.env.SHORT_PRIVACY_STATUS
  });
  if (approved.status !== 'scheduled') throw new Error('The vertical Short did not pass its publishing checks');

  const published = await agent.agents.publishing.publishContent(approved.id, { publishNow: true });
  if (published.status !== 'published' || !published.youtubeUrl) {
    throw new Error('YouTube did not confirm the public Short upload');
  }
  console.log(`Published Short "${published.title}" to ${published.youtubeUrl}`);
}

async function main() {
  const { YouTubeAutomationAgent } = require('../index');
  const agent = new YouTubeAutomationAgent();
  try {
    const initialized = await agent.initialize();
    if (!initialized || agent.setupRequired) throw new Error('The channel is not configured for AI generation');
    if (!agent.agents.publishing) throw new Error('YouTube OAuth is not configured for automatic publishing');

    await agent.scheduler?.stopAutomation();
    await runGenerationAndPublish(agent);
  } finally {
    try {
      await agent.scheduler?.stopAutomation();
    } finally {
      await agent.shutdown();
    }
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`Scheduled public publishing failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, runGenerationAndPublish };
