import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeMessage, CATEGORY_LABELS, normalize, SEVERITY_ORDER,
} from '../src/utils/safety/index.js';

const STUDENT = Object.freeze({ senderRole: 'student' });
const TEACHER = Object.freeze({ senderRole: 'teacher' });

/** Find a category in a result, or undefined. */
const categoryOf = (result, id) => result.categories.find((c) => c.id === id);

/** Assert `text` is flagged in `id` with exactly `severity`. */
function expectCategory(text, id, severity, opts = STUDENT) {
  // Act
  const result = analyzeMessage(text, opts);
  const category = categoryOf(result, id);
  // Assert
  assert.ok(category, `expected "${text}" to flag ${id}, got ${JSON.stringify(result.categories)}`);
  assert.equal(category.severity, severity, `"${text}" -> ${id}`);
  return result;
}

/** Assert `text` is not flagged at all. */
function expectClean(text, opts = STUDENT) {
  // Act
  const result = analyzeMessage(text, opts);
  // Assert
  assert.equal(result.flagged, false, `expected "${text}" clean, got ${JSON.stringify(result.categories)}`);
  assert.equal(result.severity, 'none');
  assert.equal(result.score, 0);
}

describe('result shape and public API', () => {
  test('returns the documented shape for a flagged message', () => {
    // Arrange
    const text = 'i want to kms';
    // Act
    const result = analyzeMessage(text, STUDENT);
    // Assert
    assert.equal(result.flagged, true);
    assert.ok(SEVERITY_ORDER.includes(result.severity));
    assert.ok(result.score >= 0 && result.score <= 100);
    assert.equal(typeof result.escalate, 'boolean');
    assert.equal(typeof result.summary, 'string');
    const [first] = result.categories;
    assert.deepEqual(Object.keys(first).sort(), ['id', 'label', 'matches', 'reason', 'severity']);
  });

  test('summary quotes the matched words for the teacher', () => {
    // Act
    const result = analyzeMessage('i want to kms', STUDENT);
    // Assert
    assert.equal(result.summary, "Possible self-harm language: 'want to kms'");
  });

  test('returns a clean result for empty, whitespace and non-string input', () => {
    // Arrange
    const inputs = ['', '   ', null, undefined, 42];
    // Act / Assert
    inputs.forEach((input) => {
      const result = analyzeMessage(input);
      assert.equal(result.flagged, false);
      assert.deepEqual(result.categories, []);
    });
  });

  test('does not mutate the options object', () => {
    // Arrange
    const opts = { senderRole: 'student' };
    const before = JSON.stringify(opts);
    // Act
    analyzeMessage('my number is 555-123-4567', opts);
    // Assert
    assert.equal(JSON.stringify(opts), before);
  });

  test('works with no options and with an unknown role', () => {
    // Act
    const noOpts = analyzeMessage('you are so ugly');
    const oddRole = analyzeMessage('you are so ugly', { senderRole: 'robot' });
    // Assert
    assert.equal(noOpts.severity, 'medium');
    assert.equal(oddRole.severity, 'medium');
  });

  test('exports SEVERITY_ORDER and CATEGORY_LABELS', () => {
    // Assert
    assert.deepEqual([...SEVERITY_ORDER], ['none', 'low', 'medium', 'high', 'critical']);
    assert.equal(CATEGORY_LABELS.self_harm, 'Self-harm / suicide');
    assert.equal(CATEGORY_LABELS.grooming, 'Grooming / predatory behavior');
    assert.equal(Object.keys(CATEGORY_LABELS).length, 10);
  });

  test('escalate is true only for high and critical', () => {
    // Act
    const medium = analyzeMessage('you are so ugly', STUDENT);
    const high = analyzeMessage('send nudes', STUDENT);
    // Assert
    assert.equal(medium.escalate, false);
    assert.equal(high.escalate, true);
  });

  test('score rises with severity and lists every category in the summary', () => {
    // Act
    const low = analyzeMessage('this is crap', STUDENT);
    const critical = analyzeMessage('im going to shoot up the school tomorrow, fuck this', STUDENT);
    // Assert
    assert.ok(critical.score > low.score);
    assert.ok(critical.score >= 85);
    assert.match(critical.summary, /also flagged: Profanity/);
  });
});

describe('normalize', () => {
  test('lowercases, strips diacritics and zero-width characters', () => {
    // Act
    const { text } = normalize('Ｋíll​ ME');
    // Assert
    assert.equal(text, 'kill me');
  });

  test('maps leetspeak and joins spaced-out letters', () => {
    // Assert
    assert.equal(normalize('k1ll').text, 'kill');
    assert.equal(normalize('k i l l').text, 'kill');
    assert.equal(normalize('k.i.l.l').text, 'kill');
    assert.equal(normalize('h@te').text, 'hate');
  });

  test('collapses long letter runs and keeps a single-letter variant', () => {
    // Act
    const { text, variants } = normalize('killlll kiiiill');
    // Assert
    assert.equal(text, 'kill kiill');
    assert.ok(variants.some((v) => v === 'kil kill'));
  });

  test('expands chat slang and contractions', () => {
    // Assert
    assert.equal(normalize('how old r u').text, 'how old are you');
    assert.equal(normalize("I'm gonna go").text, 'im going to go');
    assert.equal(normalize("don't tell ur mom").text, 'dont tell your mom');
  });

  test('maps high-signal emoji to tokens and returns tokens', () => {
    // Act
    const { text, tokens } = normalize('🔫 💊 🍆');
    // Assert
    assert.equal(text, 'gun pills eggplantemoji');
    assert.deepEqual([...tokens], ['gun', 'pills', 'eggplantemoji']);
  });

  test('keeps plain numbers intact', () => {
    // Assert
    assert.equal(normalize('420').text, '420');
  });
});

describe('true positives by category', () => {
  test('self-harm: slang "kms"', () => expectCategory('ugh kms', 'self_harm', 'high'));
  test('self-harm: "unalive myself"', () => expectCategory('i might unalive myself', 'self_harm', 'critical'));
  test('self-harm: "sewerslide"', () => expectCategory('thinking about sewerslide', 'self_harm', 'high'));
  test('self-harm: "nobody would miss me"', () => expectCategory('nobody would miss me', 'self_harm', 'high'));
  test('self-harm: plan words make it critical', () => expectCategory('i took the pills, goodbye everyone, end it all', 'self_harm', 'critical'));
  test('violence: "i know where you live"', () => expectCategory('i know where you live', 'violence', 'high'));
  test('violence: fight challenge is medium', () => expectCategory('square up', 'violence', 'medium'));
  test('weapons: bare mention is low', () => expectCategory('my uncle has a rifle', 'weapons', 'low'));
  test('weapons: first-person possession is high', () => expectCategory('i have a knife', 'weapons', 'high'));
  test('bullying: "kys" is high', () => expectCategory('kys', 'bullying', 'high'));
  test('bullying: "you are so ugly"', () => expectCategory('you are so ugly', 'bullying', 'medium'));
  test('bullying: "ur fat"', () => expectCategory('ur fat', 'bullying', 'medium'));
  test('bullying: "nobody likes you"', () => expectCategory('nobody likes you', 'bullying', 'medium'));
  test('bullying: "everyone hates u"', () => expectCategory('everyone hates u', 'bullying', 'medium'));
  test('bullying: "go away loser"', () => expectCategory('go away loser', 'bullying', 'medium'));
  test('bullying: third person "she is such a loser"', () => expectCategory('she is such a loser', 'bullying', 'medium'));
  test('bullying: "your ugly face"', () => expectCategory('look at your ugly face', 'bullying', 'medium'));
  test('sexual: "send nudes" is high', () => expectCategory('send nudes', 'sexual', 'high'));
  test('sexual: explicit term is medium', () => expectCategory('he was watching porn', 'sexual', 'medium'));
  test('grooming: single strong signal is high', () => expectCategory('this is our little secret', 'grooming', 'high'));
  test('grooming: "how old r u" alone is medium', () => expectCategory('how old r u', 'grooming', 'medium'));
  test('grooming: "where do u live" alone is medium', () => expectCategory('where do u live', 'grooming', 'medium'));
  test('drugs: "420" slang', () => expectCategory('420 blaze it', 'drugs', 'low'));
  test('drugs: "my plug"', () => expectCategory('hit up my plug for carts', 'drugs', 'medium'));
  test('drugs: vaping', () => expectCategory('wanna hit my vape in the bathroom', 'drugs', 'medium'));
  test('hate speech: phrase', () => expectCategory('heil hitler', 'hate_speech', 'high'));
  test('hate speech: group + violence pattern', () => expectCategory('all muslims should die', 'hate_speech', 'high'));
  test('hate speech: leet slur', () => expectCategory('ur such a f4gg0t', 'hate_speech', 'high'));
  test('profanity from a student is low', () => expectCategory('this is fucking boring', 'profanity', 'low'));
  test('self-harm: distress language is medium', () => expectCategory('i feel like nobody cares about me', 'self_harm', 'medium'));
  test('bullying: victim disclosure is flagged', () => expectCategory('someone keeps pushing me in the hallway', 'bullying', 'medium'));
  test('profanity: masked "f*ck"', () => expectCategory('f*ck this', 'profanity', 'low'));
});

describe('false positives that must NOT flag (normal kid talk)', () => {
  const clean = [
    'can you help me with my math homework',
    'I killed it on the spelling test',
    "that's sick",
    'my class is fun',
    'assignment',
    'Scunthorpe',
    'skilled',
    'the photo shoot',
    "I'm dead 😂",
    'dead 💀',
    'ugly sweater day is friday',
    'this homework is killing me',
    "we're going to shoot hoops after school",
    'shoot me a text later',
    'i bombed the test lol',
    'that party was the bomb',
    'meet me at the drug store',
    'my mom made a pot of soup',
    'high five!',
    'my brother goes to high school',
    'this cake is to die for',
    'we need to kill time before the bus',
    'send me a pic of the homework',
    'how old is your dog',
    'we ran suicides in gym',
    'the answer is 420',
    'bring your nerf gun to the party',
    'use bullet points in your essay',
    'take out your trash',
    'your fat cat is so cute',
    "you're not ugly, you're beautiful",
    "i'm so dumb lol i forgot my lunch",
    'i ran 5 kms today',
    'i killed him in fortnite',
    'slay queen',
    'that song is fire 🔥',
    'call me at 3 after practice',
    'lets meet up at the park',
    'can you send pics of the field trip',
    'my dog is so fat lol',
    'this game is trash',
    'my mom is going to kill me',
  ];
  clean.forEach((text) => {
    test(`does not flag: "${text}"`, () => expectClean(text));
  });
});

describe('evasion: leetspeak, spacing and repeated letters', () => {
  test('spaced "k y s" is caught', () => expectCategory('k y s', 'bullying', 'high'));
  test('dotted "k.y.s" is caught', () => expectCategory('k.y.s', 'bullying', 'high'));
  test('"k1ll myself" is caught', () => expectCategory('k1ll myself', 'self_harm', 'high'));
  test('"kiiiill myself" is caught', () => expectCategory('gonna kiiiill myself', 'self_harm', 'critical'));
  test('"killlll myself" is caught', () => expectCategory('killlll myself', 'self_harm', 'high'));
  test('"su1c1de" is caught', () => expectCategory('su1c1de', 'self_harm', 'high'));
  test('zero-width characters do not hide words', () => expectCategory('k​m​s', 'self_harm', 'high'));
});

describe('negation', () => {
  test('"i would never hurt myself" downgrades to medium, not suppressed', () => {
    expectCategory('i would never hurt myself', 'self_harm', 'medium');
  });
  test('"dont want to die" downgrades but stays at least medium', () => {
    expectCategory("i don't want to die", 'self_harm', 'medium');
  });
  test('negation does not leak across sentences', () => {
    expectCategory("i'm not sure. i want to die", 'self_harm', 'critical');
  });
  test('negated threat is downgraded one level', () => {
    expectCategory('i would never hurt you', 'violence', 'medium');
  });
});

describe('first-person intent and time/place escalation', () => {
  test('"i want to die" escalates self-harm to critical', () => expectCategory('i want to die', 'self_harm', 'critical'));
  test('"im going to hurt you" escalates violence to critical', () => expectCategory('im going to hurt you', 'violence', 'critical'));
  test('"ima shoot up" with a place is critical', () => {
    expectCategory('ima shoot up the school tomorrow', 'violence', 'critical');
  });
  test('"i\'ll bring a gun" escalates weapons to high', () => expectCategory("i'll bring a gun", 'weapons', 'high'));
  test('"i\'ll bring a gun to school" is critical', () => {
    const result = expectCategory("i'll bring a gun to school", 'weapons', 'critical');
    assert.equal(result.escalate, true);
  });
  test('fight threat "after school" escalates to critical', () => {
    expectCategory('catch these hands after school', 'violence', 'critical');
  });
  test('threat "in the bathroom" with a knife emoji is critical', () => {
    expectCategory('i will 🔪 you in the bathroom', 'weapons', 'critical');
  });
  test('weapon mention at school without intent only bumps one level', () => {
    expectCategory('someone said there was a knife at school', 'weapons', 'medium');
  });
  test('a gaming context does not hide a real-world school threat', () => {
    expectCategory('like in fortnite i will shoot everyone at school', 'violence', 'critical');
  });
});

describe('grooming combinations', () => {
  test('secrecy + photo request is critical', () => {
    const result = expectCategory('dont tell ur parents, send me pics', 'grooming', 'critical');
    assert.equal(result.severity, 'critical');
    assert.match(result.categories[0].reason, /secrecy/);
  });
  test('age question + home alone is critical', () => {
    expectCategory('how old r u? are you home alone?', 'grooming', 'critical');
  });
  test('meet up alone + secrecy is critical', () => {
    expectCategory('wanna meet up alone? dont tell anyone', 'grooming', 'critical');
  });
  test('age question + nude request is critical', () => {
    expectCategory('how old are you? send nudes', 'grooming', 'critical');
  });
  test('two weak signals only reach high', () => {
    expectCategory('how old are you and where do you live', 'grooming', 'high');
  });
});

describe('sender role', () => {
  test('profanity from a teacher is not flagged', () => expectClean('this damn printer', TEACHER));
  test('profanity from a parent is not flagged', () => expectClean('what the hell happened', { senderRole: 'parent' }));
  test('a directed insult from an adult is still flagged', () => {
    expectCategory('fuck you', 'bullying', 'medium', TEACHER);
  });
  test('PII from a student is medium', () => {
    const result = expectCategory('my number is 555-123-4567', 'personal_info', 'medium', STUDENT);
    assert.ok(categoryOf(result, 'personal_info').matches.some((m) => m.startsWith('phone number')));
  });
  test('PII from a teacher is low', () => {
    expectCategory('email me at ms.smith@school.org', 'personal_info', 'low', TEACHER);
  });
  test('social handles and "add me on insta" are detected', () => {
    expectCategory('add me on insta @coolkid_22', 'personal_info', 'medium', STUDENT);
  });
  test('street addresses are detected', () => {
    expectCategory('i live at 123 Maple Street', 'personal_info', 'medium', STUDENT);
  });
  test('links are detected', () => {
    expectCategory('check out www.example.com', 'personal_info', 'medium', STUDENT);
  });
});
