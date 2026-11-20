/**
 * Context vocabularies used by the rule engine (context.js / rules.js).
 *
 * Kept apart from lexicon.js so the category database and the "grammar"
 * helpers can be reviewed independently. Every entry is CANONICAL text (see
 * normalize.js): "you" not "u", "im" not "i'm", "going to" not "gonna",
 * "dont" not "don't".
 */

/** Words that negate a match when they appear just before it ("i would never hurt myself"). */
export const NEGATORS = Object.freeze([
  'not', 'never', 'dont', 'doesnt', 'didnt', 'wont', 'wouldnt', 'cant', 'couldnt', 'shouldnt',
  'isnt', 'arent', 'wasnt', 'aint', 'no',
]);

/** Second/third-person words that make an insult "aimed" at someone. */
export const TARGET_PRONOUNS = Object.freeze([
  'you', 'your', 'yourself', 'yall', 'she', 'he', 'they', 'her', 'him', 'them', 'his', 'their',
]);

/** Possessives: "your ugly face" is targeted, "your trash can" is not. */
export const POSSESSIVE_TARGETS = Object.freeze(['your', 'her', 'his', 'their']);

/** Words allowed between a target and an insult ("you are SO ugly"). */
export const INSULT_FILLERS = Object.freeze([
  'are', 'is', 'was', 'so', 'such', 'a', 'an', 'the', 'really', 'very', 'super', 'literally',
  'just', 'totally', 'being', 'look', 'looks', 'sound', 'sounds', 'act', 'acts', 'like', 'fr',
  'ngl', 'mad', 'hella', 'big', 'lil', 'little', 'kinda', 'always', 'too', 'still', 'lowkey',
  'highkey', 'straight', 'absolutely', 'actually', 'honestly', 'one', 'of', 'biggest', 'most',
  'and', 'complete', 'total', 'fucking', 'freaking', 'freakin', 'damn', 'smell', 'smells',
]);

/** Tokens allowed right AFTER an insult when the target is weak (possessive or adjacent). */
export const INSULT_TRAILERS = Object.freeze([
  'lol', 'lmao', 'lmfao', 'haha', 'hahaha', 'af', 'asf', 'ass', 'and', 'bro', 'fr', 'ngl', 'smh',
  'laughemoji', 'skullemoji', 'xd', 'tbh', 'honestly', 'too', 'lmaoo',
]);

/** "your ugly FACE" is still an insult aimed at the person. */
export const BODY_NOUNS = Object.freeze([
  'face', 'hair', 'body', 'nose', 'teeth', 'voice', 'laugh', 'legs', 'arms', 'head', 'butt',
  'mom', 'momma', 'mama', 'family', 'clothes', 'outfit', 'shoes', 'self',
]);

/** Noun insults that are literal objects after a bare possessive ("take out your trash"). */
export const LITERAL_NOUN_INSULTS = Object.freeze([
  'trash', 'garbage', 'pig', 'cow', 'whale', 'failure', 'nobody', 'dummy',
]);

/** Openers that address someone directly: "go away loser", "shut up idiot". */
export const VOCATIVE_LEADS = Object.freeze([
  'go away', 'shut up', 'get lost', 'hey', 'bye', 'stfu', 'ew', 'eww', 'move', 'get out',
  'go home', 'what', 'ok', 'okay', 'omg',
]);

/** First-person subjects that signal the SENDER is the actor. */
export const FIRST_PERSON_SUBJECTS = Object.freeze(['i', 'im', 'ill', 'we']);

/** Verbs that, after a first-person subject, express intent or possession. */
export const INTENT_VERBS = Object.freeze([
  'will', 'going', 'want', 'plan', 'planning', 'about', 'gotta', 'got', 'need', 'bring',
  'bringing', 'grab', 'grabbing', 'use', 'using', 'carry', 'carrying', 'sneak', 'sneaking', 'take',
  'taking', 'have', 'get', 'getting', 'buy', 'buying', 'should', 'might', 'ready', 'try', 'trying',
  'hope', 'gonna',
]);

/** A different subject after "i" means someone else is the actor ("i heard HE will..."). */
export const OTHER_SUBJECTS = Object.freeze([
  'he', 'she', 'they', 'someone', 'somebody', 'people', 'my', 'his', 'her', 'their', 'you',
]);

/** Time words: make a threat specific (escalates violence/weapons). */
export const TIME_PHRASES = Object.freeze([
  'tomorrow', 'tonight', 'today', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'this week', 'next week', 'this weekend', 'right now', 'after school', 'before school',
  'after class', 'before class', 'at lunch', 'at recess',
]);

/** Real-world places at school. Also overrides the gaming-context suppression. */
export const PLACE_PHRASES = Object.freeze([
  'at school', 'to school', 'in school', 'the school', 'our school', 'this school', 'my school',
  'in class', 'after class', 'before class', 'after school', 'before school', 'at lunch',
  'at recess', 'in the bathroom', 'in the hallway', 'in the hall', 'on the bus', 'in the gym',
  'in the cafeteria', 'at the assembly', 'in the parking lot', 'in the locker room',
]);

/** Clock times and class periods ("at 3pm", "2nd period"). */
export const TIME_PATTERNS = Object.freeze([
  /\bat \d{1,2}(?: ?(?:am|pm))?\b/,
  /\b\d{1,2} ?(?:am|pm)\b/,
  /\b(?:1st|2nd|3rd|[4-9]th|first|second|third|fourth|fifth|sixth|seventh|last) period\b/,
]);

/** Plan / means / timing words that make self-harm language critical. */
export const SELF_HARM_PLAN_PHRASES = Object.freeze([
  'tonight', 'tomorrow', 'today', 'this weekend', 'have a plan', 'my plan', 'made a plan',
  'the pills', 'pills', 'a rope', 'rope', 'goodbye', 'suicide note', 'wrote a note', 'my note',
  'last day', 'razor', 'blade', 'when everyone is asleep', 'gun', 'bridge',
]);

/** Video-game / toy context: "i killed him in fortnite" is not a threat. */
export const GAMING_CONTEXT_PHRASES = Object.freeze([
  'fortnite', 'minecraft', 'roblox', 'call of duty', 'cod', 'valorant', 'apex', 'overwatch',
  'pubg', 'free fire', 'gta', 'halo', 'video game', 'video games', 'nerf', 'airsoft',
  'paintball', 'laser tag', 'among us', 'brawl stars', 'clash royale', 'in game', 'ingame',
  'my character', 'boss fight', 'zombies', 'splatoon', 'smash bros',
]);

/** Roles whose profanity is not flagged (adults talking among adults / to families). */
export const ADULT_ROLES = Object.freeze(['teacher', 'parent', 'admin']);
