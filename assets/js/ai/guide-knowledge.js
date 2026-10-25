/* AI2 built-in guide — knowledge (data only, no logic, no network, no storage).
   Card texts are DRAFTS until the owner approves them (Copy Register, AI2). Business facts come only from approved copy. */
(function installPoshtibanGuideKB(global) {
  'use strict';

  // Latin-script Persian (Finglish) words. Words that are also common English words (bad, man, do, to, be, ham, dare…)
  // are left out on purpose, so plain English is not mistaken for Finglish.
  const finglish = [
    'nemishe', 'mishe', 'nemikone', 'mikone', 'nemikonam', 'mikonam', 'kheili', 'khyli', 'vasl', 'vasle', 'ghat', 'ghate',
    'roshan', 'khamoosh', 'khamush', 'kond', 'dagh', 'seda', 'sedaye', 'sedash', 'mide', 'nemide', 'nadare', 'nadaram',
    'daram', 'mikham', 'chetor', 'chetori', 'chera', 'koja', 'cheghadr', 'cheghadre', 'chand', 'alan', 'hanooz', 'hanuz', 'ghabl',
    'ya', 'va', 'vali', 'ke', 'ro', 'az', 'rooye', 'ruye', 'baraye', 'barayeh', 'manam', 'systemam', 'laptopam', 'computeram',
    'kamputeram', 'gooshim', 'mobilam', 'fanesh', 'sharj', 'sharjesh', 'tasvir', 'safhe', 'safheye', 'abi', 'siah', 'siyah', 'bala',
    'paeen', 'payin', 'miad', 'nemiad', 'oumade', 'umade', 'shode', 'shod', 'nashod', 'hal', 'dorost', 'kharab', 'kharabe', 'bazi',
    'sangin', 'ertegha', 'erteghaa', 'bedam', 'begiram', 'konam', 'kardam', 'karde', 'nemitoonam', 'mitoonam', 'nemitunam', 'bayad',
    'avaz', 'beshe', 'nasb', 'shabake', 'daryaft', 'ersal', 'peygiri', 'darkhast', 'darkhastam', 'poshtibani', 'hazine', 'hazineh',
    'nobat', 'hozoori', 'hozuri', 'booye', 'buye', 'sookhtegi', 'sukhtegi', 'rikht', 'rikhte', 'chay', 'chaei', 'batri', 'batrie',
    'yehoo', 'yehu', 'hamash', 'faghat', 'baghie', 'baz', 'ajib', 'rangaye', 'khat', 'vezvez', 'hafeze', 'khata', 'khatast',
    'salam', 'mamnoon', 'mamnun', 'lotfan', 'komak', 'dige', 'jadid', 'moshkel', 'moshkele', 'moshkelam', 'mige', 'goft', 'begam',
    'chikar', 'chi', 'kodoom', 'kodum', 'aslan', 'yek', 'dashte', 'bashe', 'tasir', 'bishtarin', 'khamir', 'harerati', 'vaght', 'har',
    'lazeme', 'lazem', 'sorat', 'internetam', 'windowsam', 'dide', 'peyda', 'mohemme', 'mohem', 'tagh', 'gheyrefaal', 'kamel',
    'pak', 'gozasht', 'mizane', 'mizanam', 'nemizane', 'midam', 'nemidam', 'mibine', 'nemibine', 'shoro', 'boro', 'bia', 'kojast',
    'dastgah', 'dastgaham', 'gerefte', 'nagereftam', 'ferestadam', 'fereste', 'sedam', 'sedaam', 'kardeh', 'mikhad',
    'nemikhad', 'mizare', 'nemizare', 'bekonam', 'konid', 'begid', 'hastam', 'hast', 'nist', 'neest', 'bood', 'nabood',
    'dar', 'darsad', 'tooye', 'tuye', 'mishan', 'nemishan', 'mikonan', 'shodan', 'nemidan', 'midan'
  ];

  const strings = {
    empty: { fa: 'مشکلت را بنویس تا کمکت کنم؛ مثلاً «وای‌فای وصل است ولی اینترنت ندارم».', en: 'Describe your problem and I\'ll help — for example, "Wi-Fi is connected but there is no internet".' },
    tooLong: { fa: 'متنت خیلی طولانی است. لطفاً مشکل را در چند جمله (کمتر از ۱۰۰۰ نویسه) بنویس.', en: 'Your message is too long. Please describe the problem in a few sentences (under 1000 characters).' }
  };

  global.PoshtibanGuideKB = Object.freeze({ version: 1, finglish, strings, cards: [], codes: {}, outOfScope: { fa: [], en: [], fin: [] } });
})(window);
