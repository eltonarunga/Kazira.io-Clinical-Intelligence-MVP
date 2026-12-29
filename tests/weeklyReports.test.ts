import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isoWeekId, weeklyReportId } from '../server/weeklyReports';
import { minimizePromptPhi } from '../server/gemini';

describe('Weekly report job helpers', () => {
  it('builds a stable ISO week id and report id', () => {
    const weekId = isoWeekId(new Date('2026-12-29T06:00:00Z'));
    assert.match(weekId, /^2026-W\d{2}$/);
    assert.equal(weeklyReportId('MFL #DEMO-01', weekId), `WEEKLY-MFL__DEMO-01-${weekId}`);
  });

  it('strips emails and Kenyan phone numbers from Gemini prompts', () => {
    const minimized = minimizePromptPhi(
      'Contact jane.doe@exampleclinic.co.ke or 0712345678 about ANON-PAT-1001'
    );
    assert.equal(minimized.includes('jane.doe@exampleclinic.co.ke'), false);
    assert.equal(minimized.includes('0712345678'), false);
    assert.equal(minimized.includes('ANON-PAT-1001'), true);
  });
});
