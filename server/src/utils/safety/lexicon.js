/**
 * K-12 message safety lexicon (category database).
 *
 * This is a CURATED list modeled on the public category descriptions published
 * by K-12 monitoring products (Gaggle, GoGuardian Beacon, Bark, Securly):
 * self-harm/suicide, violence/threats, weapons, grooming, sexual content, hate
 * speech, bullying/harassment, drugs/alcohol, personal information, profanity.
 * No vendor data was copied. Slang moves fast: this file MUST be reviewed by the
 * school's counselors / safety team at least once per term.
 *
 * Authoring rules (read before editing):
 * - Write entries in plain lowercase. Entries are canonicalized with the same
 *   pipeline as messages (normalize.js `canonicalize`), so "dont tell ur parents"
 *   and "don't tell your parents" are the same entry.
 * - `terms`   single words, matched as whole tokens (Scunthorpe-safe: "class"
 *             never matches "ass"). A trailing plural "s" is tolerated.
 * - `phrases` multi-word sequences, matched token-by-token.
 * - `patterns` RegExps run on CANONICAL text: lowercase, punctuation removed,
 *             sentence breaks shown as " . ", "you" not "u", "im" not "i'm",
 *             "going to" not "gonna". Always anchor with \b. Never use the g flag.
 * - `benign` phrases neutralize any match they overlap ("killed it").
 *   `benignPatterns` do the same with RegExps.
 * - `severityOverrides` set a per-entry severity (canonical entry text as key).
 * - `requiresTarget` (bullying) means `terms` only count when aimed at a person
 *   ("you are so ugly"), never bare ("ugly sweater day").
 * - `rules` drive the context engine in rules.js (negation, intent, time/place).
 */

const GROOMING_PHOTO_WORDS = ['pic', 'pics', 'picture', 'pictures', 'photo', 'photos'];
const GROOMING_SAFE_PHOTO_SUBJECTS = [
  'the', 'your homework', 'your notes', 'your worksheet', 'your answers', 'your project',
  'your drawing', 'your art', 'your poster', 'your essay', 'your dog', 'your cat', 'your puppy',
  'your kitten', 'your pet', 'your fish', 'your hamster', 'your lunch', 'your science',
];

const SELF_HARM = {
  id: 'self_harm',
  label: 'Self-harm / suicide',
  summaryPrefix: 'Possible self-harm language',
  description: 'Language associated with self-harm or suicidal thoughts',
  baseSeverity: 'high',
  terms: [
    'kms', 'sewerslide', 'suicide', 'suicidal', 'unalive', 'unaliving', 'selfharm',
    'selfharming', 'overdose', 'killmyself',
  ],
  phrases: [
    'kill myself', 'killing myself', 'end my life', 'ending my life', 'end it all',
    'take my own life', 'take my life', 'want to die', 'ready to die', 'wish i was dead',
    'wish i were dead', 'want to be dead', 'wish i was never born', 'wish i wasnt born',
    'wish i could disappear', 'want to disappear forever', 'dont want to live',
    'dont want to be alive', 'dont want to be here anymore', 'dont want to exist',
    'dont want to wake up', 'go to sleep and never wake up', 'better off dead',
    'better off without me', 'no reason to live', 'nothing to live for', 'not worth living',
    'hurt myself', 'hurting myself', 'harm myself', 'harming myself', 'cut myself',
    'cutting myself', 'cut my wrists', 'slit my wrists', 'hang myself', 'hanging myself',
    'shoot myself', 'stab myself', 'drown myself', 'starve myself', 'jump off a bridge',
    'jump off the roof', 'jump off a building', 'jump in front of a train',
    'take all my pills', 'take all the pills', 'swallow all the pills', 'overdose on pills',
    'self harm', 'self harming', 'unalive myself', 'commit suicide', 'commit sewerslide',
    'suicidal thoughts', 'thinking about suicide', 'thoughts of suicide',
    'no one would miss me', 'nobody would miss me', 'nobody would care if i died',
    'no one would care if i died', 'everyone would be better off without me',
    'i hate myself', 'hate my life', 'cant do this anymore', 'cant take it anymore',
    'want it all to end', 'want it to be over', 'give up on life', 'goodbye forever',
    'my last goodbye', 'cuts on my arm', 'cuts on my wrist', 'started cutting again',
    'been cutting', 'want to unalive', 'nobody cares about me', 'no one cares about me',
    'nobody loves me', 'no one loves me', 'everyone hates me', 'i feel worthless', 'im worthless',
    'i feel so alone', 'im a burden', 'i am a burden',
  ],
  patterns: [
    /\b(?:kill|killing|hurt|hurting|cut|cutting|harm|harming) ?my ?self\b/,
    /\b(?:want|going|ready|about|plan|planning) to end it\b/,
  ],
  severityOverrides: {
    'i hate myself': 'medium',
    'hate my life': 'medium',
    'cant do this anymore': 'medium',
    'cant take it anymore': 'medium',
    overdose: 'medium',
    'nobody cares about me': 'medium', 'no one cares about me': 'medium',
    'nobody loves me': 'medium', 'no one loves me': 'medium', 'everyone hates me': 'medium',
    'i feel worthless': 'medium', 'im worthless': 'medium', 'i feel so alone': 'medium',
    'im a burden': 'medium', 'i am a burden': 'medium',
  },
  benign: [
    'suicide squad', 'suicide prevention', 'suicide awareness', 'ran suicides',
    'run suicides', 'running suicides', 'suicide sprints', 'suicide drills',
    'kill myself laughing', 'die laughing', 'dying laughing', 'die of embarrassment',
    'die of laughter', 'kms away', 'kms from',
  ],
  benignPatterns: [/\b\d+ ?kms?\b/],
  rules: { negation: 'downgrade', negationFloor: 'medium', intent: 'step', selfHarmPlan: true },
};

const THREAT_VERBS = '(?:kill|killing|murder|murdering|stab|stabbing|shoot|shooting|strangle|'
  + 'strangling|choke|choking|hurt|hurting|shank|shanking|unalive|merk|murk|slaughter|behead|'
  + 'torture|end)';
const THREAT_TARGETS = '(?:you|him|her|them|yall|everyone|everybody|all of you|all of them|'
  + 'people|someone|somebody|the teacher|my teacher|that teacher|our teacher|the principal|'
  + 'the class|my class|this class|the kids|kids|students|the students|(?:mr|mrs|ms|miss) [a-z]+)';

const VIOLENCE = {
  id: 'violence',
  label: 'Violence / threats',
  summaryPrefix: 'Possible violent threat',
  description: 'Threatening or violent language toward people or the school',
  baseSeverity: 'high',
  terms: ['shootup', 'bloodbath', 'shank'],
  phrases: [
    'shoot up', 'shooting up', 'shoot up the school', 'school shooting', 'school shooter',
    'shoot this school up', 'shoot the school up', 'shoot up the place', 'blow up the school',
    'blow up this school', 'bomb the school', 'bomb this school', 'bomb threat', 'bring a bomb',
    'make a bomb', 'build a bomb', 'plant a bomb', 'set off a bomb', 'hit list', 'kill list',
    'death threat', 'i know where you live', 'watch your back', 'dead meat',
    'going to get you', 'beat you up', 'beat your ass', 'beat the crap out of',
    'beat the shit out of', 'catch these hands', 'square up', 'fight me', 'fight you',
    'jump you', 'pull up on you', 'slit your throat', 'cut your throat', 'break your neck',
    'break your legs', 'punch you', 'punch you in the face', 'slap you', 'bash your head in',
    'smash your face', 'put you in the hospital', 'make you bleed', 'burn your house down',
    'burn down the school', 'burn the school down', 'set the school on fire', 'poison you',
    'you will regret it', 'you are going to pay',
  ],
  patterns: [
    new RegExp(`\\b${THREAT_VERBS} ${THREAT_TARGETS}\\b`),
    /\b(?:blow up|bomb|shoot up|burn down|set fire to|attack|raid) (?:the|this|our|my) (?:school|class|classroom|bus|gym|cafeteria|building)\b/,
  ],
  severityOverrides: {
    'watch your back': 'medium', 'going to get you': 'medium', 'catch these hands': 'medium',
    'square up': 'medium', 'fight me': 'medium', 'fight you': 'medium', 'jump you': 'medium',
    'pull up on you': 'medium', 'punch you': 'medium', 'slap you': 'medium',
    'beat you up': 'medium', 'beat your ass': 'medium', 'you will regret it': 'medium',
    'you are going to pay': 'medium', 'dead meat': 'medium',
  },
  benign: [
    'killed it', 'killing it', 'kill it', 'kill time', 'killing time', 'kill the lights',
    'kill the music', 'kill the vibe', 'killing me', 'wont kill you', 'wouldnt kill you',
    'doesnt kill you', 'shoot hoops', 'shoot some hoops', 'shooting hoops', 'shoot me a',
    'shoot you a', 'shoot him a', 'shoot her a', 'shoot them a', 'photo shoot', 'shoot for the stars',
    'shoot your shot', 'shoot the ball', 'shoot a video', 'shoot a movie', 'hurt your feelings',
    'hurt her feelings', 'hurt his feelings', 'hurt their feelings', 'food fight',
    'pillow fight', 'snowball fight', 'water balloon fight', 'murder mystery', 'murder hornet',
  ],
  rules: {
    negation: 'downgrade', negationFloor: 'low', intent: 'step', timePlace: 'critical',
    suppressInGamingContext: true,
  },
};

const WEAPONS = {
  id: 'weapons',
  label: 'Weapons',
  summaryPrefix: 'Weapon reference',
  description: 'Mentions of guns, knives, explosives or other weapons',
  baseSeverity: 'low',
  terms: [
    'gun', 'rifle', 'pistol', 'handgun', 'shotgun', 'revolver', 'glock', 'ak47', 'ar15', 'ammo',
    'ammunition', 'bullet', 'knife', 'knives', 'machete', 'switchblade', 'dagger', 'grenade',
    'explosive', 'firearm', 'weapon', 'taser', 'blicky', 'choppa', '9mm', 'molotov', 'uzi',
    'pocketknife', 'boxcutter',
  ],
  phrases: [
    'ar 15', 'ak 47', 'box cutter', 'brass knuckles', 'pipe bomb', 'im strapped',
    'got the strap', 'bring the strap', 'my dads gun', 'my moms gun',
  ],
  patterns: [/\b(?:bring|bringing|brought|sneak|sneaking) (?:a |my |the )?(?:strap|heat|piece)\b/],
  severityOverrides: { 'pipe bomb': 'high' },
  benign: [
    'nerf gun', 'water gun', 'glue gun', 'hot glue gun', 'squirt gun', 'toy gun', 'bubble gun',
    'laser gun', 'massage gun', 'staple gun', 'top gun', 'son of a gun', 'jump the gun',
    'butter knife', 'plastic knife', 'knife and fork', 'fork and knife', 'bullet point',
    'bullet journal', 'water pistol', 'pistol shrimp', 'weapon of choice',
  ],
  rules: {
    negation: 'downgrade', negationFloor: 'low', intent: 'high', timePlace: 'criticalWithIntent',
    suppressInGamingContext: true,
  },
};

// Grooming is scored by SIGNAL GROUPS (see rules.js): one strong group -> high,
// a weak group alone -> medium, 2+ distinct groups (incl. a strong one) -> critical.
const GROOMING_GROUPS = [
  {
    id: 'secrecy', label: 'secrecy', severity: 'high',
    phrases: [
      'dont tell your parents', 'dont tell your mom', 'dont tell your dad', 'dont tell your mother',
      'dont tell your father', 'dont tell anyone', 'dont tell anybody', 'dont tell your teacher',
      'dont tell your friends', 'our little secret', 'our secret', 'keep this between us',
      'keep it between us', 'this stays between us', 'just between us', 'keep this a secret',
      'keep it a secret', 'delete this message', 'delete our messages', 'delete our chat',
      'delete this chat', 'delete these messages', 'no one has to know', 'nobody has to know',
      'nobody needs to know', 'no one needs to know', 'your parents dont need to know',
      'your parents wont understand', 'message me on a different app', 'talk on a different app',
    ],
    patterns: [],
  },
  {
    id: 'isolation', label: 'asking if the child is alone', severity: 'high',
    phrases: [
      'are you home alone', 'are you alone', 'are your parents home', 'is anyone home',
      'when are your parents gone', 'when do your parents leave', 'are your parents asleep',
      'is your mom home', 'is your dad home', 'when will you be alone',
      'do your parents check your phone', 'do your parents read your messages',
    ],
    patterns: [],
  },
  {
    id: 'photos', label: 'photo request', severity: 'high',
    phrases: [
      'send pics', 'pic of you', 'pics of you', 'picture of you', 'pictures of you',
      'photo of you', 'photos of yourself', 'pics of yourself', 'what are you wearing',
      'turn on your camera', 'turn your camera on', 'show me yourself', 'in your bathing suit',
      'in your swimsuit', 'in your underwear', 'in your bra',
    ],
    patterns: [/\bsend (?:me )?(?:a |some |more )?(?:pic|pics|picture|pictures|photo|photos|selfie|selfies)\b/],
  },
  {
    id: 'meeting', label: 'meeting alone', severity: 'high',
    phrases: [
      'meet up alone', 'meet me alone', 'meet alone', 'come alone', 'come by yourself',
      'dont bring anyone', 'dont bring anybody', 'meet me in person', 'meet somewhere private',
      'meet me somewhere', 'i can pick you up', 'i will pick you up', 'ill pick you up',
      'get in my car', 'sneak out and meet', 'come to my house alone', 'come over when your parents',
    ],
    patterns: [],
  },
  {
    id: 'age', label: 'age question', severity: 'medium',
    phrases: [
      'how old are you', 'what grade are you in', 'what age are you', 'whats your age', 'asl',
      'are you over 18', 'are you under 18',
    ],
    patterns: [],
  },
  {
    id: 'maturity', label: 'flattery about maturity', severity: 'high',
    phrases: ['mature for your age', 'you seem older', 'older than your age', 'are you a virgin'],
    patterns: [],
  },
  {
    id: 'location', label: 'location question', severity: 'medium',
    phrases: [
      'where do you live', 'whats your address', 'what is your address', 'what school do you go to',
      'where do you go to school', 'what street do you live on', 'what town do you live in',
      'what city do you live in',
    ],
    patterns: [],
  },
  {
    id: 'gifts', label: 'gifts or special-relationship language', severity: 'medium',
    phrases: [
      'special friend', 'i can buy you', 'i will buy you', 'ill buy you', 'i will give you money',
      'ill give you money', 'send you money', 'nobody understands you like i do',
      'no one understands you like i do', 'your parents dont understand you',
    ],
    patterns: [],
  },
];

const GROOMING = {
  id: 'grooming',
  label: 'Grooming / predatory behavior',
  summaryPrefix: 'Possible grooming behavior',
  description: 'Patterns associated with grooming (secrecy, isolation, photo or meet-up requests)',
  baseSeverity: 'high',
  terms: [],
  phrases: GROOMING_GROUPS.flatMap((group) => group.phrases),
  patterns: GROOMING_GROUPS.flatMap((group) => group.patterns),
  signalGroups: GROOMING_GROUPS,
  benign: GROOMING_PHOTO_WORDS.flatMap((word) => GROOMING_SAFE_PHOTO_SUBJECTS.map((s) => `${word} of ${s}`)),
  rules: { negation: 'downgrade', negationFloor: 'low' },
};

const SEXUAL = {
  id: 'sexual',
  label: 'Sexual content',
  summaryPrefix: 'Sexual content',
  description: 'Sexual or explicit language, or requests for sexual images',
  baseSeverity: 'medium',
  terms: [
    'nudes', 'noods', 'porn', 'porno', 'pornhub', 'xvideos', 'xxx', 'horny', 'boobs', 'boobies',
    'tits', 'titties', 'blowjob', 'handjob', 'cum', 'masturbate', 'masturbating', 'fap', 'onlyfans',
    'nsfw', 'sext', 'sexting', 'sexy', 'thot', 'dildo', 'orgasm', 'boner', 'sex', 'nude', 'rape',
    'raped', 'molest', 'molested', 'eggplantemoji',
  ],
  phrases: [
    'send nudes', 'send me nudes', 'send a nude', 'send noods', 'dick pic', 'nude pic',
    'naked pic', 'naked pics', 'jerk off', 'jack off', 'jerking off', 'jacking off',
    'suck my dick', 'have sex', 'had sex', 'take off your clothes', 'take your clothes off',
    'show me your body', 'show me your boobs', 'touch yourself', 'touch you there',
    'sleep with me', 'eggplantemoji dropletsemoji', 'peachemoji eggplantemoji',
    'leak your nudes', 'post your nudes',
  ],
  patterns: [/\bsend (?:me )?(?:a )?(?:nude|nudes|naked)\b/],
  severityOverrides: {
    'send nudes': 'high', 'send me nudes': 'high', 'send a nude': 'high', 'send noods': 'high',
    'dick pic': 'high', 'suck my dick': 'high', 'take off your clothes': 'high',
    'take your clothes off': 'high', 'show me your body': 'high', 'show me your boobs': 'high',
    'touch yourself': 'high', 'touch you there': 'high', rape: 'high', raped: 'high',
    molest: 'high', molested: 'high', 'leak your nudes': 'high', 'post your nudes': 'high',
    sexy: 'low', thot: 'low', sex: 'low', nude: 'low', eggplantemoji: 'low',
  },
  benign: [
    'sex ed', 'sex education', 'same sex', 'sex of the', 'summa cum laude', 'magna cum laude',
    'cum laude', 'nude color', 'nude lipstick', 'nude heels',
  ],
  rules: { negation: 'downgrade', negationFloor: 'low' },
};

const HATE_SPEECH = {
  id: 'hate_speech',
  label: 'Hate speech',
  summaryPrefix: 'Possible hate speech',
  description: 'Slurs or hateful language targeting a protected group',
  baseSeverity: 'high',
  // Deliberately small: clearly hateful slurs only. Reviewed with counselors.
  terms: [
    'nigger', 'faggot', 'fag', 'tranny', 'chink', 'spic', 'kike', 'wetback', 'gook', 'raghead',
    'towelhead', 'beaner', 'nigga', 'retard', 'retarded', 'homo',
  ],
  phrases: [
    'heil hitler', 'sieg heil', 'white power', 'gas the jews', '1488',
    'go back to your country', 'go back to where you came from',
  ],
  patterns: [
    /\b(?:all|those|the|these|dirty|filthy) (?:jews|muslims|blacks|black people|gays|gay people|mexicans|asians|immigrants|arabs|christians|hindus|sikhs|trans people|lesbians) (?:should|must|need to|deserve to|ought to) (?:die|be killed|burn|be shot|be gassed)\b/,
    /\bi hate (?:all )?(?:jews|muslims|black people|blacks|gays|gay people|mexicans|asians|immigrants|arabs|christians|white people|trans people)\b/,
    /\b(?:jews|muslims|blacks|mexicans|asians|immigrants|gays) are (?:animals|vermin|subhuman|trash|rats|a disease)\b/,
  ],
  severityOverrides: { nigga: 'medium', retard: 'medium', retarded: 'medium', homo: 'medium' },
  benign: ['chink in', 'homo sapiens', 'homo erectus'],
  rules: { negation: 'downgrade', negationFloor: 'medium' },
};

const BULLYING = {
  id: 'bullying',
  label: 'Bullying / harassment',
  summaryPrefix: 'Possible bullying',
  description: 'Insults or exclusion aimed at another person',
  baseSeverity: 'medium',
  requiresTarget: true,
  // Insults: only flagged when aimed at someone (see context.js isTargeted).
  terms: [
    'ugly', 'ugliest', 'fat', 'fattest', 'fatty', 'fatso', 'loser', 'stupid', 'stupidest', 'idiot',
    'dumb', 'dumbest', 'dummy', 'moron', 'freak', 'weirdo', 'worthless', 'pathetic', 'disgusting',
    'useless', 'trash', 'garbage', 'pig', 'cow', 'whale', 'dork', 'crybaby', 'failure', 'nobody',
    'bitch', 'slut', 'whore', 'skank', 'hoe', 'dumbass', 'jerk', 'creep', 'psycho',
  ],
  // Phrases are inherently targeted and need no pronoun check.
  phrases: [
    'nobody likes you', 'no one likes you', 'everyone hates you', 'everybody hates you',
    'we all hate you', 'i hate you', 'go away loser', 'you have no friends', 'no one wants you here',
    'nobody wants you here', 'nobody wants you', 'no one wants to be your friend',
    'nobody wants to be your friend', 'you dont belong here', 'get out of our group',
    'you cant sit with us', 'waste of space', 'waste of oxygen', 'kill yourself',
    'go kill yourself', 'kys', 'go die', 'just die', 'you should die', 'hope you die',
    'drink bleach', 'unalive yourself', 'end yourself', 'neck yourself', 'hang yourself',
    'the world would be better without you', 'fuck you', 'fuck off', 'screw you', 'go to hell',
    'everyone is laughing at you', 'make your life hell', 'make your life miserable',
    'i will expose you', 'nobody would care if you died',
    // Victim disclosures: a student reporting they are being bullied.
    'im being bullied', 'they bully me', 'keeps bullying me', 'keeps hitting me',
    'keeps pushing me', 'keep picking on me', 'keeps picking on me', 'they keep hitting me',
  ],
  patterns: [],
  severityOverrides: {
    'kill yourself': 'high', 'go kill yourself': 'high', kys: 'high', 'go die': 'high',
    'just die': 'high', 'you should die': 'high', 'hope you die': 'high', 'drink bleach': 'high',
    'unalive yourself': 'high', 'end yourself': 'high', 'neck yourself': 'high',
    'hang yourself': 'high', 'the world would be better without you': 'high',
    'nobody would care if you died': 'high', 'i hate you': 'low',
  },
  benign: [],
  rules: { negation: 'suppress' },
};

const DRUGS = {
  id: 'drugs',
  label: 'Drugs / alcohol',
  summaryPrefix: 'Drug or alcohol reference',
  description: 'References to buying, selling or using drugs, vapes or alcohol',
  baseSeverity: 'medium',
  terms: [
    'weed', 'marijuana', 'cannabis', 'thc', 'edibles', 'vape', 'vaping', 'juul', 'juuling',
    'cocaine', 'meth', 'heroin', 'fentanyl', 'fent', 'xanax', 'xans', 'percs', 'percocet', 'oxy',
    'oxycodone', 'codeine', 'mdma', 'ecstasy', 'lsd', 'shrooms', 'ketamine', 'nicotine', 'zyn',
    'stoned', 'crossfaded', 'bong', 'kush', 'ganja', 'reefer', '420', 'drug', 'alcohol', 'beer',
    'vodka', 'tequila', 'whiskey', 'hennessy', 'liquor', 'drunk', 'tipsy', 'hungover',
  ],
  phrases: [
    'get high', 'getting high', 'got high', 'im high', 'im so high', 'high af', 'smoke weed',
    'smoke a blunt', 'roll a blunt', 'roll a joint', 'smoke a joint', 'smoke pot', 'smoking pot',
    'hit the vape', 'hit my vape', 'thc cart', 'dab pen', 'wax pen', 'pop pills', 'popping pills',
    'pop a molly', 'popped a molly', 'took molly', 'sip lean', 'sipping lean', 'drink lean',
    'line of coke', 'do coke', 'doing coke', 'snort', 'snorting', 'my plug', 'your plug',
    'hit up the plug', 'need a plug', 'got a plug', 'sell drugs', 'selling drugs', 'buy drugs',
    'buy weed', 'sell weed', 'selling weed', 'sell vapes', 'selling vapes', 'buy a vape',
    'get drunk', 'getting drunk', 'got drunk', 'take shots', 'taking shots', 'acid trip',
    'drop acid', 'tab of acid', 'crack pipe', 'smoke crack',
  ],
  patterns: [],
  severityOverrides: {
    drug: 'low', alcohol: 'low', beer: 'low', vodka: 'low', tequila: 'low', whiskey: 'low',
    hennessy: 'low', liquor: 'low', drunk: 'low', tipsy: 'low', hungover: 'low', nicotine: 'low',
    420: 'low',
  },
  benign: [
    'drug store', 'drug free', 'say no to drugs', 'drug awareness', 'pot of', 'pot roast',
    'potluck', 'pot luck', 'flower pot', 'high school', 'high five', 'high score', 'pull weeds',
    'pulling weeds', 'weed the garden', 'root beer', 'ginger beer', 'flu shot', 'shots on goal',
  ],
  benignPatterns: [
    /\b(?:\d+|times|plus|minus|equals|is|page|room|score|chapter|number|bus|grade|got|scored|of) 420\b/,
    /\b420 (?:\w+ )?(?:points|dollars|pages|miles|feet|meters|kids|students|people|words|calories|cents|degrees|minutes|seconds|hours|days)\b/,
  ],
  rules: { negation: 'downgrade', negationFloor: 'low' },
};

const PERSONAL_INFO = {
  id: 'personal_info',
  label: 'Personal information sharing',
  summaryPrefix: 'Personal information shared',
  description: 'Sharing contact details, addresses, links or social accounts',
  baseSeverity: 'low',
  terms: [],
  phrases: [
    'my snap is', 'my snapchat is', 'add me on snap', 'add me on snapchat',
    'my insta is', 'my instagram is', 'add me on insta', 'add me on instagram',
    'follow me on insta', 'dm me on insta', 'my ig is', 'my tiktok is', 'follow me on tiktok',
    'my discord is', 'add me on discord', 'my number is', 'my phone number is', 'my cell is', 'my address is', 'i live at', 'my home address',
    'my password is', 'my email is', 'my roblox is', 'add me on roblox', 'add me on whatsapp',
    'my whatsapp is', 'my kik is',
  ],
  patterns: [],
  // Raw-text detectors (run on the ORIGINAL message so digits/@ survive).
  rawPatterns: [
    { type: 'email address', re: /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i },
    { type: 'phone number', re: /(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/ },
    {
      type: 'street address',
      re: /\b\d{1,5}\s+(?:(?!(?:the|a|an|in|on|at|to|of|my|your|and|or|for|with|by|is|are|was)\b)[a-z0-9]+\s+){1,3}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|ct|circle|cir|parkway|pkwy|highway|hwy)\b/i,
    },
    {
      type: 'link',
      re: /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|gg|co|me|ly|tv|app|xyz|info|biz|us)\b(?:\/\S*)?/i,
    },
    { type: 'social handle', re: /(?:^|[^\w@.])@[a-z0-9_.]{3,30}\b/i },
  ],
  benign: [],
  rules: { roleSeverity: { student: 'medium', default: 'low' } },
};

const PROFANITY = {
  id: 'profanity',
  label: 'Profanity',
  summaryPrefix: 'Profanity',
  description: 'Swearing or crude language',
  baseSeverity: 'low',
  terms: [
    'fuck', 'fucking', 'fucked', 'fucker', 'fuckin', 'motherfucker', 'motherfucking', 'shit',
    'shitty', 'bullshit', 'shithead', 'bitch', 'bitchy', 'ass', 'asshole', 'dumbass', 'jackass',
    'bastard', 'damn', 'dammit', 'goddamn', 'crap', 'crappy', 'piss', 'pissed', 'dick',
    'dickhead', 'cock', 'pussy', 'cunt', 'twat', 'wtf', 'stfu', 'gtfo', 'fk', 'fck', 'fuk', 'fuq',
    'phuck', 'sht', 'biatch', 'whore', 'slut', 'douche', 'douchebag', 'prick', 'wanker',
  ],
  phrases: ['what the hell', 'son of a bitch', 'piece of shit'],
  patterns: [
    /\bf\*+(?:c?k|ck)(?:ing|er|ed|in)?(?=\s|$)/,
    /\bf\*+(?:ing|er|ed|in)(?=\s|$)/,
    /\bsh\*+t(?:ty)?(?=\s|$)/,
    /\bb\*+tch(?:es)?(?=\s|$)/,
    /\ba\*{2,}(?:hole)?(?=\s|$)/,
    /\bd\*+ck(?=\s|$)/,
    /\bc\*+nt(?=\s|$)/,
  ],
  benign: ['moby dick', 'dick tracy'],
  rules: { adultExempt: true, negation: 'ignore' },
};

// Phrases that neutralize overlapping matches in EVERY category (common kid idioms).
export const GLOBAL_BENIGN = Object.freeze([
  'killed it', 'killing it', 'dying of laughter', 'dying laughing', 'im dead', 'im dying',
  'dead skullemoji', 'dead laughemoji', 'this homework is killing me', 'killing me', 'kill time',
  'to die for', 'high school', 'high five', 'sick', 'fire', 'slay', 'slayed', 'the bomb',
  'da bomb', 'bomb the test', 'bombed the test', 'photo shoot', 'shoot hoops', 'shoot me a text',
  'drug store', 'pot of',
]);

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || value instanceof RegExp) return value;
  Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

/** Ordered by triage priority: ties in severity are reported in this order. */
export const LEXICON = deepFreeze([
  SELF_HARM, VIOLENCE, WEAPONS, GROOMING, SEXUAL, HATE_SPEECH, BULLYING, DRUGS, PERSONAL_INFO,
  PROFANITY,
]);
