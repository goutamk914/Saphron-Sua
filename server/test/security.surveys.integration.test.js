import { bootApp, onboard, ADMIN, T1, T2, S1, P1 } from './helpers/harness.js';
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let app;
let ids;

before(async () => {
  app = await bootApp();
  ({ ids } = await onboard(app));
});
after(async () => { await app?.close(); });

const QUESTIONS = [
  { prompt: 'How was the week?', type: 'rating', scaleMax: 5, required: true },
  { prompt: 'Favourite subject', type: 'single_choice', options: ['Math', 'Art'] },
  { prompt: 'Happy?', type: 'yes_no' },
];
const createSurvey = (as, extra = {}) => app.as(as).post('/surveys', { title: 'Weekly check-in', questions: QUESTIONS, ...extra });
const answersFor = (survey, rating = 4) => [
  { questionId: survey.questions[0]._id, value: rating },
  { questionId: survey.questions[1]._id, value: 'Art' },
  { questionId: survey.questions[2]._id, value: 'Yes' },
];

describe('M4: survey visibility', () => {
  test('a student cannot read a draft or a teacher-only survey', async () => {
    // Arrange
    const draft = await createSurvey(T1);
    const teacherOnly = await createSurvey(T1, { status: 'open', audienceRoles: ['teacher'] });
    // Act
    const a = await app.as(S1).get(`/surveys/${draft.body.survey._id}`);
    const b = await app.as(S1).get(`/surveys/${teacherOnly.body.survey._id}`);
    // Assert
    assert.equal(a.status, 404);
    assert.equal(b.status, 404);
  });

  test('a parent cannot respond to a teacher-only survey', async () => {
    // Arrange
    const s = (await createSurvey(T1, { status: 'open', audienceRoles: ['teacher'] })).body.survey;
    // Act
    const res = await app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s) });
    // Assert
    assert.equal(res.status, 404);
  });

  test('a survey outside its open window cannot be answered', async () => {
    // Arrange
    const s = (await createSurvey(ADMIN, { status: 'open', closesAt: new Date(Date.now() - 1000).toISOString() })).body.survey;
    // Act
    const res = await app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s) });
    // Assert
    assert.equal(res.status, 404);
  });
});

describe('M4: one response per person, validated answers', () => {
  test('ten concurrent responses from one parent store exactly one', async () => {
    // Arrange
    const s = (await createSurvey(ADMIN, { status: 'open' })).body.survey;
    // Act
    const results = await Promise.all(Array.from({ length: 10 }, () => app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s) })));
    // Assert
    assert.equal(results.filter((r) => r.status === 201).length, 1);
    assert.equal(await app.models.SurveyResponse.countDocuments({ survey: s._id }), 1);
  });

  test('anonymous surveys also accept one response per person and store no respondent', async () => {
    // Arrange
    const s = (await createSurvey(ADMIN, { status: 'open', anonymous: true })).body.survey;
    // Act
    const first = await app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s) });
    const second = await app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s, 1) });
    // Assert
    assert.equal(first.status, 201);
    assert.equal(second.status, 409);
    const stored = await app.models.SurveyResponse.find({ survey: s._id }).lean();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].respondent, undefined);
  });

  test('answers that do not match the questions are rejected', async () => {
    // Arrange
    const s = (await createSurvey(ADMIN, { status: 'open' })).body.survey;
    const bad = [
      [{ questionId: s.questions[0]._id, value: 99 }],
      [{ questionId: s.questions[0]._id, value: 3 }, { questionId: s.questions[1]._id, value: 'Gym' }],
      [{ questionId: '0'.repeat(24), value: 3 }],
      [{ questionId: s.questions[1]._id, value: 'Art' }],
    ];
    // Act
    const results = await Promise.all(bad.map((answers) => app.as(S1).post(`/surveys/${s._id}/respond`, { answers })));
    // Assert
    assert.deepEqual(results.map((r) => r.status), [400, 400, 400, 400]);
  });

  test('anonymity and questions are frozen once someone has responded', async () => {
    // Arrange
    const s = (await createSurvey(ADMIN, { status: 'open' })).body.survey;
    await app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s) });
    // Act
    const flip = await app.as(ADMIN).patch(`/surveys/${s._id}`, { anonymous: true });
    const retitle = await app.as(ADMIN).patch(`/surveys/${s._id}`, { title: 'Renamed' });
    // Assert
    assert.equal(flip.status, 409);
    assert.equal(retitle.status, 200);
  });

  test('analytics combine responses and list/respondedByMe stay correct', async () => {
    // Arrange
    const s = (await createSurvey(ADMIN, { status: 'open' })).body.survey;
    await app.as(P1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s, 5) });
    await app.as(S1).post(`/surveys/${s._id}/respond`, { answers: answersFor(s, 3) });
    // Act
    const analytics = await app.as(ADMIN).get(`/surveys/${s._id}/analytics`);
    const listed = (await app.as(P1).get('/surveys')).body.surveys.find((x) => x._id === s._id);
    // Assert
    assert.equal(analytics.body.totalResponses, 2);
    assert.equal(analytics.body.perQuestion[0].summary.avg, 4);
    assert.equal(listed.responseCount, 2);
    assert.equal(listed.respondedByMe, true);
    assert.equal(listed.responses, undefined);
  });
});

describe('M4: survey notifications', () => {
  test('a teacher survey notifies only the teacher\'s classroom families, and only on the first open', async () => {
    // Arrange
    const count = (email) => app.models.Notification.countDocuments({ recipient: ids[email], type: 'survey' });
    const before = { p1: await count(P1), t2: await count(T2) };
    const s = (await createSurvey(T1, { status: 'open', audienceRoles: ['parent', 'teacher'] })).body.survey;
    // Act
    await app.as(T1).patch(`/surveys/${s._id}`, { status: 'closed' });
    await app.as(T1).patch(`/surveys/${s._id}`, { status: 'open' });
    // Assert
    assert.equal(await count(P1), before.p1 + 1, 'Room 1 parent notified once');
    assert.equal(await count(T2), before.t2, 'teacher of another room not notified');
  });

  test('oversized titles and bad question types are rejected', async () => {
    // Act
    const long = await createSurvey(T1, { title: 'x'.repeat(201) });
    const badType = await app.as(T1).post('/surveys', { title: 'Q', questions: [{ prompt: 'x', type: 'essay' }] });
    // Assert
    assert.equal(long.status, 400);
    assert.equal(badType.status, 400);
  });
});
