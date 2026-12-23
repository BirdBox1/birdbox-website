/* online-buy.js
 *
 * The buy box on the online course pages. Put this where it should
 * appear:
 *
 *   <div id="buy" class="ob" data-brand="tcc" data-level="1"></div>
 *   <script src="/online-buy.js"></script>
 *
 * It asks netlify/functions/online-checkout for the prices (in the
 * visitor's currency, which they can change) and the languages on
 * sale, then sends them to Stripe Checkout. Colours come from the
 * page's own --tcc / --accentText / --line / --panel variables, so it
 * matches whichever brand page it sits on.
 */
(function () {
  var box = document.getElementById("buy");
  if (!box) return;

  // Every "Start Learning Now" button glides down to the buy box.
  try { document.documentElement.style.scrollBehavior = "smooth"; } catch (e) {}

  var brand = box.getAttribute("data-brand");
  var level = box.getAttribute("data-level");
  var API = "/.netlify/functions/online-checkout";
  var SYMBOL = { EUR: "€", GBP: "£", USD: "US$", AUD: "A$", CAD: "C$" };
  var state = { offer: null, currency: null, language: null, option: "full", months: null, country: "", giftCode: "", gift: null, teeOn: false, teeCountry: "", giftOpen: false, giftErr: "", giftCode2: "", giftOpen2: false };

  // Each language named, and described, in its own words.
  var LANG_NAME = { en: "English", es: "Español", fr: "Français", it: "Italiano", de: "Deutsch", pt: "Português" };
  var LANG_NOTE = {
    en: "The whole course in English",
    es: "Todo el curso en español",
    fr: "Tout le cours en français",
    it: "Tutto il corso in italiano",
    de: "Der ganze Kurs auf Deutsch",
    pt: "Todo o curso em português",
  };
  // The rest of the box in the chosen course language. A language
  // without its own words here falls back to English.
  var WORDS = {
    en: {
      lang: "Choose your course language", course: "Your course", cur: "Choose your currency",
      where: "Where are you based?", choose: "Choose\u2026", how: "Choose how to pay",
      full: "Pay in full", fullNote: "One card payment. Instant access.",
      plan: "Monthly payments", n: "Number of payments", of: " payments of ", month: "/ month ",
      planNote: function (m) { return "Card. Instant access on the first payment; the plan ends by itself after " + m + " payments."; },
      vatMaybe: "+ VAT where applicable", vat: function (r) { return "+ " + r + "% VAT"; }, noVat: "no VAT",
      go: "Continue to secure checkout \u2192", opening: "Opening checkout\u2026",
      vatInfo: "VAT applies to buyers in the EU and UK, at the rate for the country you are based in. ",
      paidSite: "As soon as you have paid, we email you how to log in on this website and the course is already in your account.",
      paidLw: "As soon as you have paid, your BirdBox Academy login is emailed to you and the course is already in your account.",
      already: "Already enrolled? ", mine: "Go to My courses \u2192", lwLogin: "Log in to BirdBox Academy \u2192",
      needCountry: "Choose where you are based first.",
      retry: " Please try again, or email info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + "% off, until " + end + "."; },
      was: "was ",
    },
    es: {
      lang: "Elige el idioma del curso", course: "Tu curso", cur: "Elige tu moneda",
      where: "\u00bfD\u00f3nde resides?", choose: "Elige\u2026", how: "Elige c\u00f3mo pagar",
      full: "Pago \u00fanico", fullNote: "Un solo pago con tarjeta. Acceso inmediato.",
      plan: "Pagos mensuales", n: "N\u00famero de pagos", of: " pagos de ", month: "/ mes ",
      planNote: function (m) { return "Tarjeta. Acceso inmediato con el primer pago; el plan termina solo despu\u00e9s de " + m + " pagos."; },
      vatMaybe: "+ IVA si corresponde", vat: function (r) { return "+ " + r + "% IVA"; }, noVat: "sin IVA",
      go: "Continuar al pago seguro \u2192", opening: "Abriendo el pago\u2026",
      vatInfo: "Se aplica IVA a compradores de la UE y el Reino Unido, seg\u00fan el pa\u00eds donde residas. ",
      paidSite: "En cuanto pagues, te enviamos por email c\u00f3mo entrar en esta web y el curso ya estar\u00e1 en tu cuenta.",
      paidLw: "En cuanto pagues, te enviamos por email tu acceso a BirdBox Academy y el curso ya estar\u00e1 en tu cuenta.",
      already: "\u00bfYa est\u00e1s inscrito? ", mine: "Ir a Mis cursos \u2192", lwLogin: "Entrar en BirdBox Academy \u2192",
      needCountry: "Primero elige d\u00f3nde resides.",
      retry: " Vuelve a intentarlo o escribe a info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + "% de descuento, hasta el " + end + "."; },
      was: "antes ",
    },
    fr: {
      lang: "Choisissez la langue de la formation", course: "Votre formation", cur: "Choisissez votre devise",
      where: "Où résidez-vous ?", choose: "Choisir…", how: "Choisissez comment payer",
      full: "Paiement unique", fullNote: "Un seul paiement par carte. Accès immédiat.",
      plan: "Paiements mensuels", n: "Nombre de paiements", of: " paiements de ", month: "/ mois ",
      planNote: function (m) { return "Carte. Accès immédiat dès le premier paiement ; le plan s’arrête de lui-même après " + m + " paiements."; },
      vatMaybe: "+ TVA le cas échéant", vat: function (r) { return "+ TVA " + r + " %"; }, noVat: "sans TVA",
      go: "Continuer vers le paiement sécurisé →", opening: "Ouverture du paiement…",
      vatInfo: "La TVA s’applique aux acheteurs de l’UE et du Royaume-Uni, au taux du pays où vous résidez. ",
      paidSite: "Dès votre paiement, nous vous envoyons par e-mail comment vous connecter sur ce site, et la formation est déjà dans votre compte.",
      paidLw: "Dès votre paiement, vos identifiants BirdBox Academy vous sont envoyés par e-mail, et la formation est déjà dans votre compte.",
      already: "Déjà inscrit(e) ? ", mine: "Aller à Mes formations →", lwLogin: "Se connecter à BirdBox Academy →",
      needCountry: "Choisissez d’abord où vous résidez.",
      retry: " Veuillez réessayer, ou écrivez à info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday : −" + p + " %, jusqu’au " + end + "."; },
      was: "au lieu de ",
    },
    it: {
      lang: "Scegli la lingua del corso", course: "Il tuo corso", cur: "Scegli la valuta",
      where: "Dove ti trovi?", choose: "Scegli…", how: "Scegli come pagare",
      full: "Pagamento unico", fullNote: "Un solo pagamento con carta. Accesso immediato.",
      plan: "Pagamenti mensili", n: "Numero di pagamenti", of: " pagamenti da ", month: "/ mese ",
      planNote: function (m) { return "Carta. Accesso immediato con il primo pagamento; il piano termina da solo dopo " + m + " pagamenti."; },
      vatMaybe: "+ IVA dove prevista", vat: function (r) { return "+ IVA " + r + "%"; }, noVat: "senza IVA",
      go: "Vai al pagamento sicuro →", opening: "Apertura del pagamento…",
      vatInfo: "L’IVA si applica agli acquirenti di UE e Regno Unito, con l’aliquota del paese in cui ti trovi. ",
      paidSite: "Appena hai pagato, ti inviamo via email come accedere a questo sito e il corso è già nel tuo account.",
      paidLw: "Appena hai pagato, ti inviamo via email l’accesso a BirdBox Academy e il corso è già nel tuo account.",
      already: "Sei già iscritto/a? ", mine: "Vai ai miei corsi →", lwLogin: "Accedi a BirdBox Academy →",
      needCountry: "Prima scegli dove ti trovi.",
      retry: " Riprova, oppure scrivi a info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + "% di sconto, fino al " + end + "."; },
      was: "prima ",
    },
    nl: {
      lang: "Kies de taal van de cursus", course: "Je cursus", cur: "Kies je valuta",
      where: "Waar woon je?", choose: "Kies…", how: "Kies hoe je betaalt",
      full: "In één keer betalen", fullNote: "Eén kaartbetaling. Direct toegang.",
      plan: "Maandelijkse termijnen", n: "Aantal termijnen", of: " termijnen van ", month: " per maand ",
      planNote: function (m) { return "Kaartbetaling. Direct toegang na de eerste betaling. De termijnbetaling stopt automatisch na " + m + " termijnen."; },
      vatMaybe: "excl. btw waar van toepassing", vat: function (r) { return "+ " + r + "% btw"; }, noVat: "zonder btw",
      go: "Verder naar veilig betalen →", opening: "Betaling wordt geopend…",
      vatInfo: "Bij aankopen vanuit de EU en het Verenigd Koninkrijk wordt btw berekend, tegen het tarief van het land waar je woont. ",
      paidSite: "Zodra je hebt betaald, mailen we je hoe je inlogt op deze website – de cursus staat dan al in je account.",
      paidLw: "Zodra je hebt betaald, krijg je je toegang tot BirdBox Academy per e-mail – de cursus staat dan al in je account.",
      already: "Cursus al gekocht? ", mine: "Naar mijn cursussen →", lwLogin: "Inloggen bij BirdBox Academy →",
      needCountry: "Kies eerst waar je woont.",
      retry: " Probeer het nog eens of mail naar info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + "% korting, tot " + end + "."; },
      was: "was ",
    },
    "zh-tw": {
      lang: "選擇課程語言", course: "課程", cur: "選擇幣別",
      where: "你住在哪裡？", choose: "請選擇…", how: "選擇付款方式",
      full: "一次付清", fullNote: "信用卡一次付款，立即開通。",
      plan: "每月分期", n: "期數", of: " 期，每期 ", month: "／月 ",
      planNote: function (m) { return "信用卡付款。第一期付款後立即開通，" + m + " 期付完後自動結束。"; },
      vatMaybe: "+ VAT（如適用）", vat: function (r) { return "+ " + r + "% VAT"; }, noVat: "不含 VAT",
      go: "前往安全付款 →", opening: "正在開啟付款頁面…",
      vatInfo: "歐盟與英國的買家須依居住國家的稅率支付 VAT。",
      paidSite: "付款後，我們會用 Email 告訴你如何登入本網站；課程已加入你的帳號。",
      paidLw: "付款後，我們會用 Email 寄給你 BirdBox Academy 的登入資訊；課程已加入你的帳號。",
      already: "已經有帳號了嗎？", mine: "前往我的課程 →", lwLogin: "登入 BirdBox Academy →",
      needCountry: "請先選擇你住在哪裡。",
      retry: " 請再試一次，或寫信到 info@birdboxcoaching.com。",
      sale: function (p, end) { return "Black Friday：" + p + "% 折扣，至 " + end + " 止。"; },
      was: "原價 ",
    },
    "zh-cn": {
      lang: "选择课程语言", course: "课程", cur: "选择币种",
      where: "你住在哪里？", choose: "请选择…", how: "选择付款方式",
      full: "一次付清", fullNote: "银行卡一次付款，立即开通。",
      plan: "按月分期", n: "期数", of: " 期，每期 ", month: "／月 ",
      planNote: function (m) { return "银行卡付款。第一期付款后立即开通，" + m + " 期付完后自动结束。"; },
      vatMaybe: "+ VAT（如适用）", vat: function (r) { return "+ " + r + "% VAT"; }, noVat: "不含 VAT",
      go: "前往安全付款 →", opening: "正在打开付款页面…",
      vatInfo: "欧盟和英国的买家须按居住国家的税率支付 VAT。",
      paidSite: "付款后，我们会通过邮件告诉你如何登录本网站；课程已加入你的账号。",
      paidLw: "付款后，我们会通过邮件发送 BirdBox Academy 的登录信息；课程已加入你的账号。",
      already: "已经有账号了吗？", mine: "前往我的课程 →", lwLogin: "登录 BirdBox Academy →",
      needCountry: "请先选择你住在哪里。",
      retry: " 请再试一次，或发邮件至 info@birdboxcoaching.com。",
      sale: function (p, end) { return "Black Friday：" + p + "% 折扣，截至 " + end + "。"; },
      was: "原价 ",
    },
    ko: {
      lang: "과정 언어 선택", course: "과정", cur: "통화 선택",
      where: "거주 국가", choose: "선택…", how: "결제 방법 선택",
      full: "일시불", fullNote: "카드로 한 번 결제. 바로 이용할 수 있습니다.",
      plan: "월 분할 결제", n: "결제 횟수", of: "회 × ", month: "/ 월 ",
      planNote: function (m) { return "카드 결제. 첫 결제 후 바로 이용할 수 있으며, " + m + "회 결제 후 자동으로 종료됩니다."; },
      vatMaybe: "+ VAT(해당 시)", vat: function (r) { return "+ VAT " + r + "%"; }, noVat: "VAT 없음",
      go: "안전한 결제로 이동 →", opening: "결제 창을 여는 중…",
      vatInfo: "EU와 영국 구매자는 거주 국가의 세율로 VAT를 냅니다. ",
      paidSite: "결제 후 이 사이트에 로그인하는 방법을 이메일로 보내 드립니다. 과정은 이미 계정에 추가되어 있습니다.",
      paidLw: "결제 후 BirdBox Academy 접속 정보를 이메일로 보내 드립니다. 과정은 이미 계정에 추가되어 있습니다.",
      already: "이미 계정이 있으신가요? ", mine: "내 과정으로 →", lwLogin: "BirdBox Academy 로그인 →",
      needCountry: "먼저 거주 국가를 선택하세요.",
      retry: " 다시 시도하시거나 info@birdboxcoaching.com으로 연락해 주세요.",
      sale: function (p, end) { return "Black Friday: " + p + "% 할인, " + end + "까지."; },
      was: "정가 ",
    },
    ja: {
      lang: "コースの言語を選択", course: "コース", cur: "通貨を選択",
      where: "お住まいの国", choose: "選択…", how: "お支払い方法を選択",
      full: "一括払い", fullNote: "カードで1回のお支払い。すぐにご利用いただけます。",
      plan: "月々のお支払い", n: "お支払い回数", of: "回払い：各", month: "／月 ",
      planNote: function (m) { return "カード払い。初回のお支払いですぐにご利用いただけ、" + m + "回のお支払いで自動的に終了します。"; },
      vatMaybe: "（該当する場合はVAT別）", vat: function (r) { return "（VAT " + r + "%別）"; }, noVat: "VATなし",
      go: "安全なお支払いへ進む →", opening: "お支払い画面を開いています…",
      vatInfo: "EUおよび英国のお客様には、お住まいの国の税率でVATがかかります。",
      paidSite: "お支払い後、このサイトへのログイン方法をメールでお送りします。コースはすでにアカウントに追加されています。",
      paidLw: "お支払い後、BirdBox Academyへのアクセス情報をメールでお送りします。コースはすでにアカウントに追加されています。",
      already: "アカウントをお持ちですか？", mine: "マイコースへ →", lwLogin: "BirdBox Academyにログイン →",
      needCountry: "まずお住まいの国を選択してください。",
      retry: " もう一度お試しいただくか、info@birdboxcoaching.com までご連絡ください。",
      sale: function (p, end) { return "Black Friday：" + p + "%オフ、" + end + "まで。"; },
      was: "通常 ",
    },
    pl: {
      lang: "Wybierz język kursu", course: "Twój kurs", cur: "Wybierz walutę",
      where: "Gdzie mieszkasz?", choose: "Wybierz…", how: "Wybierz sposób płatności",
      full: "Jednorazowa płatność", fullNote: "Jedna płatność kartą. Natychmiastowy dostęp.",
      plan: "Płatności miesięczne", n: "Liczba płatności", of: " × ", month: "/ miesiąc ",
      planNote: function (m) { return "Karta. Natychmiastowy dostęp po pierwszej płatności; plan kończy się sam po wszystkich płatnościach (liczba: " + m + ")."; },
      vatMaybe: "+ VAT, jeśli dotyczy", vat: function (r) { return "+ " + r + "% VAT"; }, noVat: "bez VAT",
      go: "Przejdź do bezpiecznej płatności →", opening: "Otwieranie płatności…",
      vatInfo: "Kupujący w UE i Wielkiej Brytanii płacą VAT według stawki kraju, w którym mieszkają. ",
      paidSite: "Po płatności wyślemy ci e-mailem, jak zalogować się na tej stronie; kurs będzie już na twoim koncie.",
      paidLw: "Po płatności otrzymasz e-mailem dostęp do BirdBox Academy; kurs będzie już na twoim koncie.",
      already: "Masz już konto? ", mine: "Przejdź do moich kursów →", lwLogin: "Zaloguj się do BirdBox Academy →",
      needCountry: "Najpierw wybierz, gdzie mieszkasz.",
      retry: " Spróbuj ponownie lub napisz na info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + "% zniżki, do " + end + "."; },
      was: "wcześniej ",
    },
    pt: {
      lang: "Escolhe a língua do curso", course: "O teu curso", cur: "Escolhe a tua moeda",
      where: "Onde vives?", choose: "Escolher…", how: "Escolhe como pagas",
      full: "Pagamento único", fullNote: "Um pagamento com cartão. Acesso imediato.",
      plan: "Pagamentos mensais", n: "Número de pagamentos", of: " pagamentos de ", month: "/ mês ",
      planNote: function (m) { return "Cartão. Acesso imediato com o primeiro pagamento; o plano termina sozinho após " + m + " pagamentos."; },
      vatMaybe: "+ IVA, quando aplicável", vat: function (r) { return "+ " + r + "% IVA"; }, noVat: "sem IVA",
      go: "Continuar para o pagamento seguro →", opening: "A abrir o pagamento…",
      vatInfo: "Compradores na UE e no Reino Unido pagam IVA, à taxa do país onde vivem. ",
      paidSite: "Assim que pagares, enviamos-te por e-mail como entrar neste site; o curso já vai estar na tua conta.",
      paidLw: "Assim que pagares, recebes por e-mail o teu acesso à BirdBox Academy; o curso já vai estar na tua conta.",
      already: "Já tens conta? ", mine: "Ir para os meus cursos →", lwLogin: "Entrar na BirdBox Academy →",
      needCountry: "Escolhe primeiro onde vives.",
      retry: " Tenta novamente ou escreve para info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + "% de desconto, até " + end + "."; },
      was: "antes ",
    },
    de: {
      lang: "Wähle die Kurssprache", course: "Dein Kurs", cur: "Wähle deine Währung",
      where: "Wo wohnst du?", choose: "Auswählen…", how: "Wähle, wie du zahlst",
      full: "Einmalzahlung", fullNote: "Eine Kartenzahlung. Sofortiger Zugang.",
      plan: "Monatliche Raten", n: "Anzahl der Raten", of: " Raten à ", month: " pro Monat ",
      planNote: function (m) { return "Kartenzahlung. Sofortiger Zugang nach der ersten Zahlung. Die Ratenzahlung endet automatisch nach " + m + " Raten."; },
      vatMaybe: "zzgl. MwSt., wo zutreffend", vat: function (r) { return "+ " + r + " % MwSt."; }, noVat: "ohne MwSt.",
      go: "Weiter zur sicheren Zahlung →", opening: "Zahlung wird geöffnet…",
      vatInfo: "Bei Käufen aus der EU und dem Vereinigten Königreich fällt MwSt. an, zum Satz des Landes, in dem du wohnst. ",
      paidSite: "Sobald du bezahlt hast, schicken wir dir per E-Mail, wie du dich auf dieser Website einloggst – der Kurs ist dann schon in deinem Konto.",
      paidLw: "Sobald du bezahlt hast, bekommst du deinen BirdBox Academy-Zugang per E-Mail – der Kurs ist dann schon in deinem Konto.",
      already: "Kurs bereits gebucht? ", mine: "Zu meinen Kursen →", lwLogin: "Bei BirdBox Academy einloggen →",
      needCountry: "Wähle zuerst, wo du wohnst.",
      retry: " Bitte versuch es noch einmal oder schreib an info@birdboxcoaching.com.",
      sale: function (p, end) { return "Black Friday: " + p + " % Rabatt, bis " + end + "."; },
      was: "statt ",
    },
  };
  // the box speaks the website's language when we have its words (a German
  // visitor buying the English course still reads German), else the course's
  function W() { return WORDS[window.BB_LANG] || WORDS[state.language] || WORDS.en; }

  // The language picked to start with: ?lang=es in the link, else the
  // visitor's browser language when the course is sold in it.
  function startLanguage(list) {
    var codes = list.map(function (l) { return l.language; });
    var want = null;
    try { want = new URLSearchParams(location.search).get("lang"); } catch (e) {}
    if (want && codes.indexOf(want) > -1) return want;
    // on the translated site (/es/...) the course in that language first
    if (window.BB_LANG && codes.indexOf(window.BB_LANG) > -1) return window.BB_LANG;
    var nav = String((navigator.languages && navigator.languages[0]) || navigator.language || "").slice(0, 2).toLowerCase();
    if (codes.indexOf(nav) > -1) return nav;
    return codes[0] || null;
  }

  // Every country, named in English, for the "Where are you based?" list.
  var CODES = ("AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FR GA GB GD GE GH GI GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KM KN KR KW KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NZ OM PA PE PG PH PK PL PR PS PT PY QA RE RO RS RU RW SA SB SC SD SE SG SI SK SL SM SN SO SR SS SV SY SZ TD TG TH TJ TL TM TN TO TR TT TW TZ UA UG US UY UZ VA VC VE VN VU WS XK YE ZA ZM ZW").split(" ");
  // Named in the chosen course language, so a Spanish buyer reads España.
  var countryLists = {};
  function countries() {
    // The page's own language first (same as the words in the box), so a
    // German page lists "Tschad" and "Georgien" (Sarah, 18 Dec 2026).
    var lang = WORDS[window.BB_LANG] ? window.BB_LANG : WORDS[state.language] ? state.language : "en";
    if (countryLists[lang]) return countryLists[lang];
    var names = null;
    try { names = new Intl.DisplayNames([lang], { type: "region" }); } catch (e) { names = null; }
    function countryName(c) {
      if (c === "XK") return "Kosovo";
      try { return (names && names.of(c)) || c; } catch (e) { return c; }
    }
    return (countryLists[lang] = CODES.map(function (c) { return { code: c, name: countryName(c) }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, lang); }));
  }

  function vatFor(code) {
    var list = (state.offer && state.offer.vat) || [];
    for (var i = 0; i < list.length; i++) if (list[i].code === code) return list[i].rate;
    return 0;
  }

  var css = document.createElement("style");
  css.textContent = [
    ".ob{border:1px solid #4A4446;border-top:4px solid var(--tcc);background:#2B2628;padding:28px 26px;scroll-margin-top:20px;box-shadow:0 18px 50px rgba(0,0,0,.45)}",
    ".ob-row{display:flex;flex-wrap:wrap;gap:18px;align-items:flex-end;margin-bottom:22px}",
    ".ob-step{font-size:15px;font-weight:800;color:var(--ink);margin:0 0 12px;letter-spacing:.02em}",
    ".ob-field label{display:block;font-size:15px;font-weight:700;color:var(--ink);margin-bottom:8px}",
    ".ob-field label b{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--tcc);color:#0C1116;font-size:13px;margin-right:8px;vertical-align:1px}",
    ".ob-opt .ob-field label{font-size:14px}",
    ".ob-field select{background:#1E1A1B;color:var(--ink);border:1px solid #6A6466;padding:12px 14px;font-size:18px;min-width:210px;border-radius:4px}",
    ".ob-only{font-size:18px;font-weight:700;padding:12px 0}",
    ".ob-opts{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:18px}",
    "@media(max-width:620px){.ob-opts{grid-template-columns:1fr}}",
    ".ob-opt select{min-width:0;width:100%}",
    ".ob-opt{display:block;border:1px solid #5A5456;background:#38322F;transition:border-color .15s,background .15s;padding:16px 18px;cursor:pointer;text-align:left;color:var(--ink);font:inherit}",
    ".ob-opt:hover{border-color:#8A8385}",
    ".ob-opt[aria-pressed=true]{border-color:var(--tcc);box-shadow:inset 0 0 0 1px var(--tcc);background:#403834}",
    ".ob-opt[aria-pressed=true] .ob-opt__k::before{content:\"\\2713  \"}",
    ".ob-opt__note,.ob-small{color:#B7B1B3!important}",
    ".ob-langs .ob-opt__k{font-size:20px;letter-spacing:.04em;text-transform:none;color:var(--ink)}",
    ".ob-opt__lang{font-size:15px;color:#B7B1B3;margin-top:2px}",
    ".ob-opt__k{font-size:13px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:var(--accentText);margin-bottom:6px}",
    ".ob-opt__amt{font-size:30px;font-weight:800}",
    ".ob-opt__amt small{font-size:13px;font-weight:600;color:var(--muted)}",
    ".ob-opt__note{font-size:15px;color:var(--muted);margin-top:4px;line-height:1.45}",
    ".ob-go{cursor:pointer;font-family:inherit}",
    ".ob-go[disabled]{opacity:.6;cursor:wait}",
    ".ob-small{font-size:14px;line-height:1.6;color:var(--muted);margin:14px 0 0}",
    ".ob-err{color:#F0797D;font-size:14px;margin:12px 0 0}",
    ".ob-sale{background:var(--tcc);color:#0C1116;font-weight:800;font-size:17px;letter-spacing:.02em;padding:12px 16px;margin:0 0 22px}",
    ".ob-tee{border:1px solid #5A5456;background:#38322F;padding:16px 18px;margin:14px 0 18px;color:var(--ink)}",
    ".ob-tee.on{border-color:var(--tcc);box-shadow:inset 0 0 0 1px var(--tcc)}",
    ".ob-tee__tick{display:flex;gap:14px;align-items:flex-start;cursor:pointer}",
    ".ob-tee__tick input{width:22px;height:22px;flex:none;margin:2px 0 0;accent-color:var(--tcc)}",
    ".ob-tee__tick b{display:block;font-size:17px;line-height:1.35}",
    ".ob-tee__pics{display:flex;gap:6px;margin-left:auto;flex:none}",
    ".ob-tee__pics img{width:88px;height:88px;object-fit:cover;background:#fff;display:block}",
    "@media(max-width:620px){.ob-tee{padding:14px}.ob-tee__tick{gap:10px}.ob-tee__pics img{width:64px;height:64px}.ob-tee__pics img+img{display:none}}",
    ".ob-tee__tick>span:nth-child(2){min-width:0}",
    ".ob-tee .ob-field{margin-top:14px}",
    ".ob-tee .ob-field select{min-width:0;width:100%;max-width:420px;box-sizing:border-box}",
    ".ob-was{font-size:15px;font-weight:600;color:#B7B1B3;margin-top:2px}",
    ".ob-was s{color:#B7B1B3}",
    "@media(min-width:1001px){.ob-tiles{grid-template-columns:repeat(4,1fr)!important}}",
  ].join("\n");
  document.head.appendChild(css);

  function money(cents, cur) {
    var n = cents / 100;
    // German writes "570 €" and "1.234,50 €" (Michaela, 15 Dec 2026)
    if (window.BB_LANG === "de") {
      var de = n % 1 === 0 ? n.toLocaleString("de-DE") : n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return de + " " + (SYMBOL[cur] || cur).trim();
    }
    var txt = n % 1 === 0 ? n.toLocaleString("en-GB") : n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (SYMBOL[cur] || cur + " ") + txt;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function render() {
    var o = state.offer;
    box.innerHTML = "";

    var w = W();
    // Black Friday (27-30 Nov 2026): the sale says so at the top, and Pay
    // in full shows the old price struck through
    if (o.sale) {
      var endTxt = "";
      try { endTxt = new Date(o.sale.ends).toLocaleDateString(({ es: "es-ES", fr: "fr-FR", it: "it-IT", de: "de-DE", pt: "pt-PT", pl: "pl-PL", ja: "ja-JP", ko: "ko-KR", "zh-tw": "zh-TW", "zh-cn": "zh-CN", nl: "nl-NL" })[state.language] || "en-GB", { day: "numeric", month: "long", timeZone: "Europe/Dublin" }); } catch (e) {}
      box.appendChild(el("div", "ob-sale", (w.sale || WORDS.en.sale)(o.sale.percent, endTxt)));
    }
    var currencies = Object.keys(o.prices);
    if (!currencies.length || !o.languages.length) {
      box.appendChild(el("p", "ob-small", "Online enrolment is opening soon. Email info@birdboxcoaching.com and we will get you started."));
      return;
    }

    var n = 0;
    function stepLabel(text, forId) {
      var l = el("label");
      var b = el("b", null, String(++n));
      l.appendChild(b);
      l.appendChild(document.createTextNode(text));
      if (forId) l.htmlFor = forId;
      return l;
    }

    var row = el("div", "ob-row");

    // Language — only asked when there is a choice, and asked first, as
    // large tiles in each language's own words so nobody misses it.
    if (o.languages.length > 1) {
      var lh = el("div", "ob-field");
      lh.appendChild(stepLabel(w.lang));
      box.appendChild(lh);
      var lt = el("div", "ob-opts ob-langs");
      o.languages.forEach(function (l) {
        var b = el("button", "ob-opt");
        b.type = "button";
        b.setAttribute("aria-pressed", String(l.language === state.language));
        b.appendChild(el("div", "ob-opt__k", LANG_NAME[l.language] || l.language));
        b.appendChild(el("div", "ob-opt__lang", LANG_NOTE[l.language] || l.label));
        b.onclick = function () { state.language = l.language; render(); };
        lt.appendChild(b);
      });
      box.appendChild(lt);
    } else {
      var only = el("div", "ob-field");
      var ol = el("label", null, w.course);
      only.appendChild(ol);
      only.appendChild(el("div", "ob-only", o.languages[0].label));
      row.appendChild(only);
    }

    var cf = el("div", "ob-field");
    var cl = stepLabel(w.cur, "ob-cur");
    var cs = el("select");
    cs.id = "ob-cur";
    currencies.forEach(function (c) {
      var op = el("option", null, c);
      op.value = c;
      cs.appendChild(op);
    });
    cs.value = state.currency;
    cs.onchange = function () { state.currency = cs.value; recheckGift(); render(); };
    cf.appendChild(cl); cf.appendChild(cs);
    row.appendChild(cf);

    // Where they are based decides the VAT, so it is asked here, filled
    // in from where they are browsing.
    var kf = el("div", "ob-field");
    var kl = stepLabel(w.where, "ob-country");
    var ks = el("select");
    ks.id = "ob-country";
    var blank = el("option", null, w.choose);
    blank.value = "";
    ks.appendChild(blank);
    countries().forEach(function (c) {
      var op = el("option", null, c.name);
      op.value = c.code;
      ks.appendChild(op);
    });
    ks.value = state.country;
    ks.onchange = function () { state.country = ks.value; recheckGift(); render(); };
    kf.appendChild(kl); kf.appendChild(ks);
    row.appendChild(kf);
    box.appendChild(row);

    var price = o.prices[state.currency];
    var rate = state.country ? vatFor(state.country) : 0;
    var vatNote = !state.country ? w.vatMaybe
      : rate > 0 ? w.vat(rate) : w.noVat;

    var ph = el("div", "ob-field");
    ph.appendChild(stepLabel(w.how));
    box.appendChild(ph);

    var opts = el("div", "ob-opts");
    function option(key, label, amt, per, note, extra) {
      var b = el("div", "ob-opt");
      b.setAttribute("role", "button");
      b.tabIndex = 0;
      b.setAttribute("aria-pressed", state.option === key ? "true" : "false");
      b.appendChild(el("div", "ob-opt__k", label));
      var a = el("div", "ob-opt__amt", amt + " ");
      a.appendChild(el("small", null, per));
      b.appendChild(a);
      b.appendChild(el("div", "ob-opt__note", note));
      if (extra) b.appendChild(extra);
      b.onclick = function (e) {
        if (e.target && e.target.tagName === "SELECT") return;
        if (state.option !== key) { state.option = key; render(); }
      };
      opts.appendChild(b);
    }

    // With a gift card: what is left to pay, VAT included, and only
    // Pay in full (on a plan the card would only reach the first month).
    // With a gift card, the card comes off first. Pay in full shows what
    // is left; monthly payments split what is left. A card that covers
    // everything leaves Pay in full only.
    var g = state.gift;
    var base = g ? g.remaining_net_cents : price;
    // one or two gift cards (the second, e.g. a Christmas bonus card, pays after the first)
    var g2 = g && g.second;
    var giftNote = g ? (g2 ? "Gift cards " + g.code + " and " + g2.code + " pay " : "Gift card " + g.code + " pays ") +
      money(g.covered_cents + (g2 ? g2.covered_cents : 0), state.currency) + (rate > 0 ? " including VAT" : "") +
      (g.balance_after_cents > 0 ? ". " + money(g.balance_after_cents, state.currency) + " stays on " + g.code : "") +
      (g2 && g2.balance_after_cents > 0 ? ". " + money(g2.balance_after_cents, state.currency) + " stays on " + g2.code : "") + "." : "";
    if (g && g.free) state.option = "full";

    option("full", w.full, money(base, state.currency), g && g.free ? "" : vatNote, g ? giftNote : w.fullNote);
    if (o.sale && o.sale.was && o.sale.was[state.currency] && !g) {
      var wasEl = el("div", "ob-was", w.was || WORDS.en.was);
      wasEl.appendChild(el("s", null, money(o.sale.was[state.currency], state.currency)));
      var fullOpt = opts.lastChild; fullOpt.insertBefore(wasEl, fullOpt.children[2]);
    }

    if (!(g && g.free)) {
    var eachLeft = Math.round(base / state.months);
    // How many months, 3 to 8.
    var mwrap = el("div", "ob-field");
    mwrap.style.marginTop = "10px";
    var ml = el("label", null, w.n);
    ml.htmlFor = "ob-months";
    var msel = el("select");
    msel.id = "ob-months";
    o.months.forEach(function (n) {
      var op = el("option", null, n + w.of + money(Math.round(base / n), state.currency));
      op.value = String(n);
      msel.appendChild(op);
    });
    msel.value = String(state.months);
    msel.onchange = function () { state.months = parseInt(msel.value, 10); state.option = "plan"; render(); };
    mwrap.appendChild(ml); mwrap.appendChild(msel);

    option("plan", w.plan, money(eachLeft, state.currency), w.month + vatNote,
      g ? giftNote + " " + w.planNote(state.months) : w.planNote(state.months), mwrap);
    }
    box.appendChild(opts);

    box.appendChild(giftBox());
    var tb = teeBox();
    if (tb) box.appendChild(tb);

    var go = el("button", "tcc-cta ob-go", w.go);
    go.type = "button";
    go.onclick = function () { buy(go); };
    box.appendChild(go);

    box.appendChild(el("p", "ob-small",
      w.vatInfo + (o.on_site ? w.paidSite : w.paidLw)));

    var li = el("p", "ob-small");
    li.appendChild(document.createTextNode(w.already));
    var la = el("a", null, o.on_site ? w.mine : w.lwLogin);
    la.href = o.on_site ? "/learn/" : "https://www.birdboxacademy.com";
    la.style.color = "var(--accentText)";
    la.style.fontWeight = "700";
    li.appendChild(la);
    box.appendChild(li);

    var err = el("p", "ob-err");
    err.id = "ob-err";
    err.hidden = true;
    box.appendChild(err);
  }

  // The "Class of" online course tee in the same payment (netlify/lib/tee.mjs):
  // paid in full today, price and postage including VAT. Not with a gift card,
  // which is for courses; the tee can still be bought in Learn afterwards.
  function teeOffer() { return !state.gift && state.offer.tees && state.offer.tees[state.currency] || null; }
  function teeZone(t, c) {
    for (var k in t.zones) if (t.zones[k].indexOf(c) > -1) return k;
    return null;
  }
  function teeBox() {
    var t = teeOffer();
    if (!t) return null;
    var wrap = el("div", "ob-tee" + (state.teeOn ? " on" : ""));
    var tick = el("label", "ob-tee__tick");
    var input = el("input");
    input.type = "checkbox"; input.id = "ob-tee"; input.checked = state.teeOn;
    input.onchange = function () {
      state.teeOn = input.checked;
      if (state.teeOn && !state.teeCountry && teeZone(t, state.country)) state.teeCountry = state.country;
      render(); document.getElementById("ob-tee").focus();
    };
    var text = el("span");
    text.appendChild(el("b", null, "Add your Class of " + t.label.slice(-4) + " tee"));
    var cost = el("span");
    cost.appendChild(el("span", null, money(t.price_cents, state.currency)));
    cost.appendChild(document.createTextNode(" "));
    cost.appendChild(el("span", null, "+ postage"));
    text.appendChild(cost);
    text.appendChild(el("div", "ob-opt__note", "Made for people on this course, for your year. After paying you choose your size and give your address in BirdBox Learn, and we print it and post it to you."));
    var pics = el("span", "ob-tee__pics");
    [t.back, t.front].forEach(function (src) { var im = el("img"); im.src = src; im.alt = ""; im.loading = "lazy"; pics.appendChild(im); });
    tick.appendChild(input); tick.appendChild(text); tick.appendChild(pics);
    wrap.appendChild(tick);
    if (!state.teeOn) return wrap;

    var f = el("div", "ob-field");
    var l = el("label", null, "The country to post it to"); l.htmlFor = "ob-tee-country";
    var s = el("select"); s.id = "ob-tee-country";
    var blank = el("option", null, W().choose); blank.value = ""; s.appendChild(blank);
    countries().forEach(function (c) {
      if (!teeZone(t, c.code)) return;
      var op = el("option", null, c.name); op.value = c.code; s.appendChild(op);
    });
    s.value = state.teeCountry;
    s.onchange = function () { state.teeCountry = s.value; render(); document.getElementById("ob-tee-country").focus(); };
    f.appendChild(l); f.appendChild(s);
    wrap.appendChild(f);
    var z = teeZone(t, state.teeCountry);
    var note = el("div", "ob-opt__note");
    if (z) {
      note.appendChild(el("span", null, "Tee and postage"));
      note.appendChild(document.createTextNode(": " + money(t.price_cents + t.postage[z], state.currency) + ". "));
      note.appendChild(el("span", null, "Your tee is paid in full today."));
    } else {
      note.appendChild(el("span", null, "Postage depends on where we send it, so we need this before you pay."));
      note.appendChild(document.createTextNode(" "));
      note.appendChild(el("span", null, "Not listed? You can order your tee in BirdBox Learn after paying."));
    }
    wrap.appendChild(note);
    return wrap;
  }

  // "Have a gift card?" — checked against the server for the chosen
  // currency and country, since the card pays towards the price with VAT.
  function giftBox() {
    var wrap = el("div", "ob-field ob-gift");
    wrap.style.marginTop = "4px";
    if (state.gift) {
      var p = el("p", "ob-small");
      var two = state.gift.second;
      p.appendChild(document.createTextNode((two ? "Gift cards " + state.gift.code + " and " + two.code : "Gift card " + state.gift.code) + " applied. "));
      var rm = el("a", null, "Remove");
      rm.href = "#";
      rm.style.color = "var(--accentText)";
      rm.onclick = function (e) { e.preventDefault(); state.gift = null; state.giftCode = ""; state.giftCode2 = ""; state.giftOpen2 = false; render(); };
      p.appendChild(rm);
      wrap.appendChild(p);
      // room for a second card (Nathan, 21 Nov 2026), unless the first covers it all
      if (!two && !state.gift.free) {
        if (!state.giftOpen2) {
          var t2 = el("a", null, "Have another gift card?");
          t2.href = "#"; t2.style.color = "var(--accentText)"; t2.style.fontWeight = "700";
          t2.onclick = function (e) { e.preventDefault(); state.giftOpen2 = true; render(); var i2 = document.getElementById("ob-gift2"); if (i2) i2.focus(); };
          var tp2 = el("p", "ob-small"); tp2.appendChild(t2); wrap.appendChild(tp2);
        } else {
          var line2 = el("div"); line2.style.display = "flex"; line2.style.gap = "8px"; line2.style.marginTop = "8px";
          var inp2 = el("input"); inp2.id = "ob-gift2"; inp2.type = "text"; inp2.autocomplete = "off";
          inp2.setAttribute("autocapitalize", "characters"); inp2.spellcheck = false;
          inp2.placeholder = "GIFT-XXXX-XXXX"; inp2.value = state.giftCode2; inp2.style.flex = "1";
          inp2.setAttribute("aria-label", "Second gift card code");
          var ap2 = el("button", "tcc-cta", "Apply"); ap2.type = "button"; ap2.style.width = "auto"; ap2.style.padding = "0 18px";
          ap2.onclick = function () { state.giftCode2 = inp2.value.trim(); checkGift(); };
          inp2.onkeydown = function (e) { if (e.key === "Enter") { e.preventDefault(); ap2.onclick(); } };
          line2.appendChild(inp2); line2.appendChild(ap2); wrap.appendChild(line2);
        }
        if (state.giftErr) wrap.appendChild(el("p", "ob-err", state.giftErr));
      }
      return wrap;
    }
    if (!state.giftOpen) {
      var t = el("a", null, "Have a gift card?");
      t.href = "#";
      t.style.color = "var(--accentText)";
      t.style.fontWeight = "700";
      t.onclick = function (e) { e.preventDefault(); state.giftOpen = true; render(); var i = document.getElementById("ob-gift"); if (i) i.focus(); };
      var tp = el("p", "ob-small");
      tp.appendChild(t);
      wrap.appendChild(tp);
      return wrap;
    }
    var l = el("label", null, "Gift card code");
    l.htmlFor = "ob-gift";
    var line = el("div");
    line.style.display = "flex";
    line.style.gap = "8px";
    var inp = el("input");
    inp.id = "ob-gift";
    inp.type = "text";
    inp.autocomplete = "off";
    inp.setAttribute("autocapitalize", "characters");
    inp.spellcheck = false;
    inp.placeholder = "GIFT-XXXX-XXXX";
    inp.value = state.giftCode;
    inp.style.flex = "1";
    var ap = el("button", "tcc-cta", "Apply");
    ap.type = "button";
    ap.style.width = "auto";
    ap.style.padding = "0 18px";
    ap.onclick = function () { state.giftCode = inp.value.trim(); checkGift(); };
    inp.onkeydown = function (e) { if (e.key === "Enter") { e.preventDefault(); ap.onclick(); } };
    line.appendChild(inp); line.appendChild(ap);
    wrap.appendChild(l); wrap.appendChild(line);
    if (state.giftErr) {
      var er = el("p", "ob-err", state.giftErr);
      wrap.appendChild(er);
    }
    return wrap;
  }

  function checkGift() {
    if (!state.giftCode) return;
    if (!state.country) { state.giftErr = W().needCountry; render(); return; }
    state.giftErr = "";
    fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ check_gift: true, code: state.giftCode, code2: state.giftCode2 || undefined, brand: brand, level: level, currency: state.currency, country: state.country }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.ok) { state.gift = d; state.giftErr = ""; state.giftOpen2 = false; }
        else if (state.giftCode2) { state.giftCode2 = ""; state.giftErr = (d && d.error) || "That gift card code isn't recognised"; }
        else { state.gift = null; state.giftErr = (d && d.error) || "That gift card code isn't recognised"; }
        render();
      })
      .catch(function () { state.giftErr = "Could not check that code. Please try again."; render(); });
  }

  // Currency or country changed: the card's share changes with them.
  function recheckGift() {
    if (!state.gift) return;
    state.gift = null;
    state.giftOpen = true;
    setTimeout(checkGift, 0);
  }

  function showError(msg) {
    var e = document.getElementById("ob-err");
    if (!e) return;
    e.textContent = msg;
    e.hidden = false;
  }

  function buy(btn) {
    if (!state.country) {
      showError(W().needCountry);
      var k = document.getElementById("ob-country");
      if (k) k.focus();
      return;
    }
    var tee = teeOffer();
    if (tee && state.teeOn && !teeZone(tee, state.teeCountry)) {
      showError("Choose the country to post your tee to.");
      document.getElementById("ob-tee-country").focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = W().opening;
    fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lang: window.BB_LANG || undefined,
        brand: brand,
        level: level,
        language: state.language,
        currency: state.currency,
        option: state.option,
        months: state.months,
        country: state.country,
        tee: tee && state.teeOn ? { country: state.teeCountry } : undefined,
        code: state.gift ? state.gift.code : undefined,
        code2: state.gift && state.gift.second ? state.gift.second.code : undefined,
        return_path: location.pathname,
      }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.url) { location.href = d.url; return; }
        throw new Error((d && d.error) || "Checkout could not start.");
      })
      .catch(function (e) {
        btn.disabled = false;
        btn.textContent = W().go;
        showError(e.message + W().retry);
      });
  }

  box.textContent = "Loading prices…";
  fetch(API + "?brand=" + encodeURIComponent(brand) + "&level=" + encodeURIComponent(level))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || d.error) throw new Error((d && d.error) || "No prices");
      state.offer = d;
      state.currency = d.currency;
      state.months = d.months && d.months.length ? d.months[0] : 3;
      state.country = d.country && CODES.indexOf(d.country) > -1 ? d.country : "";
      state.language = startLanguage(d.languages);
      render();
    })
    .catch(function () {
      box.innerHTML = "";
      box.appendChild(el("p", "ob-small", "Prices could not be loaded. Refresh the page, or email info@birdboxcoaching.com."));
    });
})();
