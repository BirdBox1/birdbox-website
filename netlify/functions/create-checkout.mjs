// netlify/functions/create-checkout.mjs
//
// POST { slug, option: "full" | "deposit" | "klarna" | "plan", months?: 2-6, code?: "GROUP5" }
//   -> { url: "https://checkout.stripe.com/..." }
//
// Runs server-side only. The service key never reaches the browser,
// and the discounted price is recalculated here — never trusted from
// the page, which only ever sends the code itself.
//
// VAT: admission to a physical event is taxed where the VENUE is, not
// where the buyer is. So we look the course's country up in vat_rates
// and attach that fixed Stripe tax rate to the line item. We do NOT
// use automatic_tax, which would tax the buyer's country instead, and
// which cannot be combined with tax_rates anyway.
// The Level 1 online course can be added to the same payment at 50%
// (body.online = { language, country, months }). It is its own line with
// its own VAT, for the BUYER's country: see netlify/lib/online-bolt-on.mjs.
// So can the seminar's "Class of" tee (body.tee = { country }), with VAT for
// the country it is posted to: see netlify/lib/tee.mjs.
// Courses in countries with no vat_rates row are charged no tax, nor
// are courses in a country flagged seminars_exempt (Ireland).
//
// INVOICES: every purchase also creates a real numbered invoice with
// a PDF, not just a Stripe receipt. A receipt has no invoice number
// and no net/VAT breakdown, so a business buyer cannot put it in
// their books — which is exactly what a German gym owner asked for.
// Stripe numbers them sequentially and pulls the company address and
// VAT number off the account.
//
// The invoice is created silently: it sits against the customer for
// whoever asks, rather than emailing a formal document to every
// individual who buys a place for themselves.
//
// NO_AUTO_INVOICE lists any venue country left out while its VAT
// position is unsettled. Switzerland was, until October 2026: no VAT
// is charged there, and its invoices now show none.

import { watch } from "../lib/watch.mjs"; // first: see lib/watch.mjs
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import { priceWithDiscount, priceWithPass } from "./validate-discount.mjs";
import { withLocalPrice } from "../lib/local-price.mjs";
import { needsLevel1, readPrereqToken } from "../lib/prereq.mjs";
import { seminarTee, quoteTee } from "../lib/tee.mjs";
import { vatList } from "./online-checkout.mjs";
import { quoteBoltOn, boltOnLineItem, boltOnSubmit, boltOnTerms } from "../lib/online-bolt-on.mjs";

// Bump this whenever the wording at /agreements/ changes.
const WAIVER_VERSION = "2026-12-v1";

// Deposit is 25% unless the course carries its own deposit_cents.
const DEPOSIT_RATE = 0.25;

// The balance is taken from the saved card this many days before
// the course starts, so nobody attends without having paid.
const BALANCE_DAYS_BEFORE = 14;

// Monthly payments: this much is paid today, the rest is split into
// PLAN_MONTHS equal monthly payments from the same card. Booking with
// less than PLAN_LATE_DAYS to go, the first payment is larger.
const PLAN_FIRST_RATE = 0.15;
const PLAN_FIRST_RATE_LATE = 0.25;
const PLAN_LATE_DAYS = 28;
const PLAN_MONTHS = [2, 3, 4, 5, 6];

// "2026-10-29" -> "29 Oct 2026" (or "29 oct 2026" for a Spanish booking)
function nice(isoDate, lang) {
  return new Date(isoDate + "T12:00:00Z").toLocaleDateString(lang || "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

// A booking made on the Spanish site (/es/..., Nathan 14 Dec 2026): the
// checkout wording in Spanish, and back to the Spanish pages afterwards.
// Anything else is English, exactly as before.
const SITE_LANGS = ["es", "fr", "it", "de", "pt", "pl", "ja", "ko", "zh-tw", "zh-cn", "nl"];
// Stripe's own names for the Chinese checkout pages
const STRIPE_LOCALE = { "zh-tw": "zh-TW", "zh-cn": "zh" };
const ES = {
  first: "Nombre del participante",
  last: "Apellidos del participante",
  onlineLang: "Idioma de tu curso online de apoyo",
  prereq: (p) => `¿Has completado ${p} en los últimos 5 años?`,
  yes: "Sí",
  notYet: "Todavía no, por favor contactadme",
  terms: "He leído y acepto las condiciones de venta de BirdBox Coaching y la asunción de riesgos y exención de responsabilidad.",
  depositName: (t) => `${t} — depósito`,
  planName: (t) => `${t} — primer pago`,
  depositNote: (bal, days) => `Depósito. El resto, ${bal}, se cobra automáticamente ${days} días antes del curso.`,
  planNote: (m, each, start) => `Primer pago. Después ${m} pagos mensuales de unos ${each}, que se cobran automáticamente de esta tarjeta a partir del ${start}. 0% de interés: el mismo total que pagando de una vez.`,
  localNote: (pct, list) => `Reducido un ${pct}% desde ${list} para compensar el tipo de cambio.`,
  codeGift: (code, off, gift, pays) => `Código ${code} aplicado: ${off} de descuento. La tarjeta regalo ${gift} paga ${pays} con IVA incluido; el resto se paga aquí.`,
  gift: (gift, pays) => `La tarjeta regalo ${gift} paga ${pays} con IVA incluido; el resto se paga aquí.`,
  pass: (off, first, last) => `Alumno de Level 1 Online: ${off} de descuento. Reservado para ${first} ${last}.`,
  code: (code, off) => `Código ${code} aplicado: ${off} de descuento.`,
  vat: (pct) => `El IVA del ${pct} se añade al pagar.`,
  plusVat: " más IVA",
  planSubmit: (first, plus, bal, m, parts) => `Hoy pagas ${first}${plus}. El resto, ${bal}${plus}, se cobra de esta tarjeta en ${m} pagos mensuales (${parts}). 0% de interés: pagas exactamente el mismo total que pagando de una vez. Esto es un compromiso de pagar el importe completo del curso.`,
  depositSubmit: (dep, plus, bal, days) => `Pagas un depósito de ${dep}${plus}. El resto, ${bal}${plus}, se cobrará de esta tarjeta ${days} días antes de que empiece el curso.`,
  on: "el",
};

const FR = {
  first: "Prénom du participant",
  last: "Nom du participant",
  onlineLang: "Langue de votre cours en ligne associé",
  prereq: (p) => `Avez-vous suivi ${p} ces 5 dernières années ?`,
  yes: "Oui",
  notYet: "Pas encore, merci de me contacter",
  terms: "J’ai lu et j’accepte les conditions de vente de BirdBox Coaching ainsi que l’acceptation des risques et la décharge de responsabilité.",
  depositName: (t) => `${t} — acompte`,
  planName: (t) => `${t} — premier paiement`,
  depositNote: (bal, days) => `Acompte. Le solde, ${bal}, est prélevé automatiquement ${days} jours avant le cours.`,
  planNote: (m, each, start) => `Premier paiement. Ensuite ${m} paiements mensuels d’environ ${each}, prélevés automatiquement sur cette carte à partir du ${start}. 0 % d’intérêt : le même total qu’en une seule fois.`,
  localNote: (pct, list) => `Réduit de ${pct} % par rapport à ${list} pour compenser le taux de change.`,
  codeGift: (code, off, gift, pays) => `Code ${code} appliqué : ${off} de réduction. La carte cadeau ${gift} règle ${pays} TVA incluse ; le reste se paie ici.`,
  gift: (gift, pays) => `La carte cadeau ${gift} règle ${pays} TVA incluse ; le reste se paie ici.`,
  pass: (off, first, last) => `Élève du Level 1 Online : ${off} de réduction. Réservé à ${first} ${last}.`,
  code: (code, off) => `Code ${code} appliqué : ${off} de réduction.`,
  vat: (pct) => `La TVA (${pct}) est ajoutée au moment du paiement.`,
  plusVat: " + TVA",
  planSubmit: (first, plus, bal, m, parts) => `Vous payez aujourd’hui ${first}${plus}. Le solde, ${bal}${plus}, sera prélevé sur cette carte en ${m} paiements mensuels (${parts}). 0 % d’intérêt : vous payez exactement le même total qu’en une seule fois. Il s’agit d’un engagement à payer l’intégralité du prix du cours.`,
  depositSubmit: (dep, plus, bal, days) => `Vous payez un acompte de ${dep}${plus}. Le solde, ${bal}${plus}, sera prélevé sur cette carte ${days} jours avant le début du cours.`,
  on: "le",
};

const IT = {
  first: "Nome del partecipante",
  last: "Cognome del partecipante",
  onlineLang: "Lingua del corso online abbinato",
  prereq: (p) => `Hai completato ${p} negli ultimi 5 anni?`,
  yes: "Sì",
  notYet: "Non ancora, contattatemi",
  terms: "Ho letto e accetto le condizioni di vendita di BirdBox Coaching e l’accettazione dei rischi e liberatoria di responsabilità.",
  depositName: (t) => `${t} — acconto`,
  planName: (t) => `${t} — primo pagamento`,
  depositNote: (bal, days) => `Acconto. Il saldo, ${bal}, viene addebitato automaticamente ${days} giorni prima del corso.`,
  planNote: (m, each, start) => `Primo pagamento. Poi ${m} pagamenti mensili di circa ${each}, addebitati automaticamente su questa carta a partire dal ${start}. 0% di interessi: lo stesso totale del pagamento unico.`,
  localNote: (pct, list) => `Ridotto del ${pct}% rispetto a ${list} per compensare il tasso di cambio.`,
  codeGift: (code, off, gift, pays) => `Codice ${code} applicato: ${off} di sconto. La carta regalo ${gift} copre ${pays} IVA inclusa; il resto si paga qui.`,
  gift: (gift, pays) => `La carta regalo ${gift} copre ${pays} IVA inclusa; il resto si paga qui.`,
  pass: (off, first, last) => `Studente del Level 1 Online: ${off} di sconto. Riservato a ${first} ${last}.`,
  code: (code, off) => `Codice ${code} applicato: ${off} di sconto.`,
  vat: (pct) => `L’IVA (${pct}) viene aggiunta al pagamento.`,
  plusVat: " + IVA",
  planSubmit: (first, plus, bal, m, parts) => `Oggi paghi ${first}${plus}. Il resto, ${bal}${plus}, viene addebitato su questa carta in ${m} pagamenti mensili (${parts}). 0% di interessi: paghi esattamente lo stesso totale del pagamento unico. È un impegno a pagare l’intero importo del corso.`,
  depositSubmit: (dep, plus, bal, days) => `Paghi un acconto di ${dep}${plus}. Il resto, ${bal}${plus}, verrà addebitato su questa carta ${days} giorni prima dell’inizio del corso.`,
  on: "il",
};

const KO = {
  first: "참가자 이름",
  last: "참가자 성",
  onlineLang: "지원 온라인 과정의 언어",
  prereq: (p) => `최근 5년 이내에 ${p} 과정을 수료하셨나요?`,
  yes: "예",
  notYet: "아직 아니요, 연락 부탁드립니다",
  terms: "BirdBox Coaching의 판매 약관과 위험 인수 및 면책 조항을 읽었으며 이에 동의합니다.",
  depositName: (t) => `${t} – 예약금`,
  planName: (t) => `${t} – 첫 결제`,
  depositNote: (bal, days) => `예약금입니다. 잔액 ${bal}은(는) 과정 시작 ${days}일 전에 자동으로 결제됩니다.`,
  planNote: (m, each, start) => `첫 결제입니다. 이후 ${start}부터 이 카드로 매월 약 ${each}씩 ${m}회 자동 결제됩니다. 무이자: 일시불과 같은 총액입니다.`,
  localNote: (pct, list) => `환율을 반영하여 ${list}에서 ${pct}% 할인된 가격입니다.`,
  codeGift: (code, off, gift, pays) => `코드 ${code} 적용: ${off} 할인. 기프트 카드 ${gift}(으)로 VAT 포함 ${pays}이(가) 결제되며, 나머지는 여기서 결제합니다.`,
  gift: (gift, pays) => `기프트 카드 ${gift}(으)로 VAT 포함 ${pays}이(가) 결제되며, 나머지는 여기서 결제합니다.`,
  pass: (off, first, last) => `Level 1 Online 수강생: ${off} 할인. 예약자: ${first} ${last}.`,
  code: (code, off) => `코드 ${code} 적용: ${off} 할인.`,
  vat: (pct) => `결제 시 VAT(${pct})가 추가됩니다.`,
  plusVat: " + VAT",
  planSubmit: (first, plus, bal, m, parts) => `오늘 ${first}${plus}을(를) 결제합니다. 나머지 ${bal}${plus}은(는) 이 카드로 매월 ${m}회(${parts}) 결제됩니다. 무이자: 일시불과 정확히 같은 총액입니다. 계속하면 과정 전체 금액을 결제하는 데 동의하게 됩니다.`,
  depositSubmit: (dep, plus, bal, days) => `예약금 ${dep}${plus}을(를) 결제합니다. 나머지 ${bal}${plus}은(는) 과정 시작 ${days}일 전에 이 카드로 결제됩니다.`,
  on: ", ",
};

// Chinese, Taiwan (Traditional) and China (Simplified), 18 Dec 2026
const NL = {
  first: "Voornaam deelnemer",
  last: "Achternaam deelnemer",
  onlineLang: "Taal van je bijbehorende online cursus",
  prereq: (p) => `Heb je ${p} in de afgelopen 5 jaar afgerond?`,
  yes: "Ja",
  notYet: "Nog niet, neem contact met me op",
  terms: "Ik heb de verkoopvoorwaarden van BirdBox Coaching en de risicoaanvaarding en afstandsverklaring gelezen en ga ermee akkoord.",
  depositName: (t) => `${t} – aanbetaling`,
  planName: (t) => `${t} – eerste termijn`,
  depositNote: (bal, days) => `Aanbetaling. Het restbedrag van ${bal} wordt ${days} dagen voor de cursus automatisch afgeschreven.`,
  planNote: (m, each, start) => `Eerste termijn. Daarna ${m} maandelijkse termijnen van ongeveer ${each}, die vanaf ${start} automatisch van deze kaart worden afgeschreven. 0% rente: hetzelfde totaal als in één keer betalen.`,
  localNote: (pct, list) => `${pct}% lager dan ${list} om de wisselkoers te compenseren.`,
  codeGift: (code, off, gift, pays) => `Code ${code} toegepast: ${off} korting. De cadeaukaart ${gift} betaalt ${pays} incl. btw; de rest betaal je hier.`,
  gift: (gift, pays) => `De cadeaukaart ${gift} betaalt ${pays} incl. btw; de rest betaal je hier.`,
  pass: (off, first, last) => `Level 1 Online-deelnemer: ${off} korting. Gereserveerd voor ${first} ${last}.`,
  code: (code, off) => `Code ${code} toegepast: ${off} korting.`,
  vat: (pct) => `De btw (${pct}) wordt bij het afrekenen toegevoegd.`,
  plusVat: " excl. btw",
  planSubmit: (first, plus, bal, m, parts) => `Vandaag betaal je ${first}${plus}. De rest, ${bal}${plus}, wordt in ${m} maandelijkse termijnen (${parts}) van deze kaart afgeschreven. 0% rente: je betaalt precies hetzelfde totaal als in één keer betalen. Hiermee verplicht je je om de volledige cursusprijs te betalen.`,
  depositSubmit: (dep, plus, bal, days) => `Je betaalt een aanbetaling van ${dep}${plus}. De rest, ${bal}${plus}, wordt ${days} dagen voor de start van de cursus van deze kaart afgeschreven.`,
  on: "op",
};

const ZH_TW = {
  first: "參加者名字",
  last: "參加者姓氏",
  onlineLang: "配套線上課程的語言",
  prereq: (p) => `你在過去 5 年內完成過 ${p} 嗎？`,
  yes: "是",
  notYet: "還沒有，請與我聯絡",
  terms: "我已閱讀並同意 BirdBox Coaching 的銷售條款，以及風險承擔與免責聲明。",
  depositName: (t) => `${t}－訂金`,
  planName: (t) => `${t}－第一期付款`,
  depositNote: (bal, days) => `訂金。尾款 ${bal} 將在課程開始前 ${days} 天自動扣款。`,
  planNote: (m, each, start) => `第一期付款。之後從 ${start} 起，每月自動從這張卡扣款約 ${each}，共 ${m} 期。0% 利息：總額與一次付清相同。`,
  localNote: (pct, list) => `依匯率調整，比 ${list} 便宜 ${pct}%。`,
  codeGift: (code, off, gift, pays) => `已套用優惠碼 ${code}：折抵 ${off}。禮物卡 ${gift} 支付含 VAT 的 ${pays}，其餘在此付款。`,
  gift: (gift, pays) => `禮物卡 ${gift} 支付含 VAT 的 ${pays}，其餘在此付款。`,
  pass: (off, first, last) => `Level 1 線上課程學員：折抵 ${off}。名額保留給 ${first} ${last}。`,
  code: (code, off) => `已套用優惠碼 ${code}：折抵 ${off}。`,
  vat: (pct) => `付款時將加收 VAT（${pct}）。`,
  plusVat: " + VAT",
  planSubmit: (first, plus, bal, m, parts) => `你今天支付 ${first}${plus}。其餘 ${bal}${plus} 將分 ${m} 個月從這張卡扣款（${parts}）。0% 利息：總額與一次付清完全相同。繼續即表示你同意支付全部課程費用。`,
  depositSubmit: (dep, plus, bal, days) => `你支付訂金 ${dep}${plus}。其餘 ${bal}${plus} 將在課程開始前 ${days} 天從這張卡扣款。`,
  on: "，",
};
const ZH_CN = {
  first: "参加者名字",
  last: "参加者姓氏",
  onlineLang: "配套线上课程的语言",
  prereq: (p) => `你在过去 5 年内完成过 ${p} 吗？`,
  yes: "是",
  notYet: "还没有，请与我联系",
  terms: "我已阅读并同意 BirdBox Coaching 的销售条款，以及风险承担与免责声明。",
  depositName: (t) => `${t}－定金`,
  planName: (t) => `${t}－第一期付款`,
  depositNote: (bal, days) => `定金。尾款 ${bal} 将在课程开始前 ${days} 天自动扣款。`,
  planNote: (m, each, start) => `第一期付款。之后从 ${start} 起，每月自动从这张卡扣款约 ${each}，共 ${m} 期。0% 利息：总额与一次付清相同。`,
  localNote: (pct, list) => `按汇率调整，比 ${list} 便宜 ${pct}%。`,
  codeGift: (code, off, gift, pays) => `已使用优惠码 ${code}：减免 ${off}。礼品卡 ${gift} 支付含 VAT 的 ${pays}，其余在此付款。`,
  gift: (gift, pays) => `礼品卡 ${gift} 支付含 VAT 的 ${pays}，其余在此付款。`,
  pass: (off, first, last) => `Level 1 线上课程学员：减免 ${off}。名额保留给 ${first} ${last}。`,
  code: (code, off) => `已使用优惠码 ${code}：减免 ${off}。`,
  vat: (pct) => `付款时将加收 VAT（${pct}）。`,
  plusVat: " + VAT",
  planSubmit: (first, plus, bal, m, parts) => `你今天支付 ${first}${plus}。其余 ${bal}${plus} 将分 ${m} 个月从这张卡扣款（${parts}）。0% 利息：总额与一次付清完全相同。继续即表示你同意支付全部课程费用。`,
  depositSubmit: (dep, plus, bal, days) => `你支付定金 ${dep}${plus}。其余 ${bal}${plus} 将在课程开始前 ${days} 天从这张卡扣款。`,
  on: "，",
};

const JA = {
  first: "参加者の名",
  last: "参加者の姓",
  onlineLang: "サポート用オンラインコースの言語",
  prereq: (p) => `過去5年以内に${p}を修了していますか？`,
  yes: "はい",
  notYet: "まだです。連絡をください",
  terms: "BirdBox Coachingの販売規約、およびリスクの引き受けと免責事項を読み、同意します。",
  depositName: (t) => `${t}（デポジット）`,
  planName: (t) => `${t}（初回のお支払い）`,
  depositNote: (bal, days) => `デポジットです。残額${bal}はコース開始の${days}日前に自動で請求されます。`,
  planNote: (m, each, start) => `初回のお支払いです。その後、${start}からこのカードに毎月約${each}が自動で請求されます（全${m}回）。金利0%：一括払いと同じ合計金額です。`,
  localNote: (pct, list) => `為替レートに合わせて、${list}から${pct}%割引しています。`,
  codeGift: (code, off, gift, pays) => `コード${code}を適用しました：${off}割引。ギフトカード${gift}でVAT込み${pays}をお支払いいただき、残りをこちらでお支払いください。`,
  gift: (gift, pays) => `ギフトカード${gift}でVAT込み${pays}をお支払いいただき、残りをこちらでお支払いください。`,
  pass: (off, first, last) => `レベル1オンライン受講者：${off}割引。${last} ${first}様のお席です。`,
  code: (code, off) => `コード${code}を適用しました：${off}割引。`,
  vat: (pct) => `お支払い時にVAT（${pct}）が加算されます。`,
  plusVat: "（税別）",
  planSubmit: (first, plus, bal, m, parts) => `本日のお支払いは${first}${plus}です。残額${bal}${plus}は、このカードに月々${m}回（${parts}）で請求されます。金利0%：一括払いとまったく同じ合計金額です。続行すると、コース料金の全額をお支払いいただくことに同意したことになります。`,
  depositSubmit: (dep, plus, bal, days) => `デポジット${dep}${plus}をお支払いいただきます。残額${bal}${plus}は、コース開始の${days}日前にこのカードに請求されます。`,
  on: "、",
};

const PL = {
  first: "Imię uczestnika",
  last: "Nazwisko uczestnika",
  onlineLang: "Język twojego kursu online wspierającego",
  prereq: (p) => `Czy w ciągu ostatnich 5 lat ukończono ${p}?`,
  yes: "Tak",
  notYet: "Jeszcze nie, proszę o kontakt",
  terms: "Przeczytano i akceptuję Warunki sprzedaży BirdBox Coaching oraz Przyjęcie ryzyka i zrzeczenie się odpowiedzialności.",
  depositName: (t) => `${t} – zaliczka`,
  planName: (t) => `${t} – pierwsza płatność`,
  depositNote: (bal, days) => `Zaliczka. Pozostała kwota, ${bal}, zostanie pobrana automatycznie ${days} dni przed kursem.`,
  planNote: (m, each, start) => `Pierwsza płatność. Potem płatności miesięczne (liczba: ${m}) po około ${each}, pobierane automatycznie z tej karty od ${start}. 0% odsetek: ta sama łączna kwota co przy jednorazowej płatności.`,
  localNote: (pct, list) => `Obniżone o ${pct}% względem ${list}, aby wyrównać kurs walut.`,
  codeGift: (code, off, gift, pays) => `Kod ${code} zastosowany: ${off} zniżki. Karta podarunkowa ${gift} pokrywa ${pays} z VAT; resztę płacisz tutaj.`,
  gift: (gift, pays) => `Karta podarunkowa ${gift} pokrywa ${pays} z VAT; resztę płacisz tutaj.`,
  pass: (off, first, last) => `Uczestnictwo w Level 1 Online: ${off} zniżki. Zarezerwowane dla: ${first} ${last}.`,
  code: (code, off) => `Kod ${code} zastosowany: ${off} zniżki.`,
  vat: (pct) => `VAT (${pct}) zostanie doliczony przy płatności.`,
  plusVat: " + VAT",
  planSubmit: (first, plus, bal, m, parts) => `Dziś płacisz ${first}${plus}. Reszta, ${bal}${plus}, zostanie pobrana z tej karty w płatnościach miesięcznych (liczba: ${m}; ${parts}). 0% odsetek: płacisz dokładnie tę samą łączną kwotę co przy jednorazowej płatności. Kontynuując, zobowiązujesz się do zapłaty pełnej ceny kursu.`,
  depositSubmit: (dep, plus, bal, days) => `Płacisz zaliczkę w wysokości ${dep}${plus}. Reszta, ${bal}${plus}, zostanie pobrana z tej karty ${days} dni przed rozpoczęciem kursu.`,
  on: "–",
};

const PT = {
  first: "Nome próprio do participante",
  last: "Apelido do participante",
  onlineLang: "Língua do teu curso online de apoio",
  prereq: (p) => `Concluíste o ${p} nos últimos 5 anos?`,
  yes: "Sim",
  notYet: "Ainda não, por favor contactem-me",
  terms: "Li e aceito os Termos de Venda da BirdBox Coaching e a Assunção de Risco e Exoneração de Responsabilidade.",
  depositName: (t) => `${t} – sinal`,
  planName: (t) => `${t} – primeiro pagamento`,
  depositNote: (bal, days) => `Sinal. O restante, ${bal}, é cobrado automaticamente ${days} dias antes do curso.`,
  planNote: (m, each, start) => `Primeiro pagamento. Seguem-se ${m} pagamentos mensais de cerca de ${each}, cobrados automaticamente neste cartão a partir de ${start}. 0% de juros: o mesmo total que pagar de uma só vez.`,
  localNote: (pct, list) => `Reduzido ${pct}% face a ${list} para compensar a taxa de câmbio.`,
  codeGift: (code, off, gift, pays) => `Código ${code} aplicado: ${off} de desconto. O cartão-oferta ${gift} cobre ${pays} com IVA incluído; pagas o resto aqui.`,
  gift: (gift, pays) => `O cartão-oferta ${gift} cobre ${pays} com IVA incluído; pagas o resto aqui.`,
  pass: (off, first, last) => `Participante do Level 1 Online: ${off} de desconto. Reservado para ${first} ${last}.`,
  code: (code, off) => `Código ${code} aplicado: ${off} de desconto.`,
  vat: (pct) => `O IVA (${pct}) é adicionado no pagamento.`,
  plusVat: " + IVA",
  planSubmit: (first, plus, bal, m, parts) => `Hoje pagas ${first}${plus}. O restante, ${bal}${plus}, é cobrado neste cartão em ${m} pagamentos mensais (${parts}). 0% de juros: pagas exatamente o mesmo total que pagarias de uma só vez. Ao continuar, comprometes-te a pagar o preço total do curso.`,
  depositSubmit: (dep, plus, bal, days) => `Pagas um sinal de ${dep}${plus}. O restante, ${bal}${plus}, é cobrado neste cartão ${days} dias antes do início do curso.`,
  on: "a",
};

const DE = {
  first: "Vorname der teilnehmenden Person",
  last: "Nachname der teilnehmenden Person",
  onlineLang: "Sprache deines begleitenden Online-Kurses",
  prereq: (p) => `Hast du ${p} in den letzten 5 Jahren abgeschlossen?`,
  yes: "Ja",
  notYet: "Noch nicht, bitte kontaktiert mich",
  terms: "Ich habe die Verkaufsbedingungen von BirdBox Coaching sowie die Risikoübernahme und den Haftungsausschluss gelesen und akzeptiere sie.",
  depositName: (t) => `${t} – Anzahlung`,
  planName: (t) => `${t} – erste Rate`,
  depositNote: (bal, days) => `Anzahlung. Der Restbetrag von ${bal} wird ${days} Tage vor dem Kurs automatisch abgebucht.`,
  planNote: (m, each, start) => `Erste Rate. Danach ${m} monatliche Raten von etwa ${each}, die ab dem ${start} automatisch von dieser Karte abgebucht werden. 0 % Zinsen: derselbe Gesamtbetrag wie bei Einmalzahlung.`,
  localNote: (pct, list) => `Um ${pct} % gegenüber ${list} reduziert, um den Wechselkurs auszugleichen.`,
  codeGift: (code, off, gift, pays) => `Code ${code} eingelöst: ${off} Rabatt. Die Geschenkkarte ${gift} deckt ${pays} inkl. MwSt.; den Rest zahlst du hier.`,
  gift: (gift, pays) => `Die Geschenkkarte ${gift} deckt ${pays} inkl. MwSt.; den Rest zahlst du hier.`,
  pass: (off, first, last) => `Level 1 Online-Teilnahme: ${off} Rabatt. Reserviert für ${first} ${last}.`,
  code: (code, off) => `Code ${code} eingelöst: ${off} Rabatt.`,
  vat: (pct) => `Die MwSt. (${pct}) wird beim Bezahlen hinzugefügt.`,
  plusVat: " zzgl. MwSt.",
  planSubmit: (first, plus, bal, m, parts) => `Heute zahlst du ${first}${plus}. Der Rest, ${bal}${plus}, wird in ${m} monatlichen Raten (${parts}) von dieser Karte abgebucht. 0 % Zinsen: Du zahlst genau denselben Gesamtbetrag wie bei Einmalzahlung. Damit verpflichtest du dich, den vollen Kurspreis zu zahlen.`,
  depositSubmit: (dep, plus, bal, days) => `Du zahlst eine Anzahlung von ${dep}${plus}. Der Rest, ${bal}${plus}, wird ${days} Tage vor Kursbeginn von dieser Karte abgebucht.`,
  on: "am",
};

function addMonths(isoDate, months) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

// Stripe rejects a custom field label longer than this.
const LABEL_MAX = 50;

// Venue countries that get no automatic invoice, by ISO code.
// Delete an entry once its VAT position is settled and every seminar
// there starts invoicing itself. Nothing else needs changing.
const NO_AUTO_INVOICE = [];

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

const __watched = async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  try {
    const body = await req.json();
    const lang = SITE_LANGS.includes(body.lang) ? body.lang : "";
    const es = { es: ES, fr: FR, it: IT, de: DE, pt: PT, pl: PL, ja: JA, ko: KO, "zh-tw": ZH_TW, "zh-cn": ZH_CN, nl: NL }[lang] || null; // the wording in the booking language (named "es" from when Spanish was the only one)
    const langPath = lang ? "/" + lang : "";
    const slug = body.slug;
    const option = body.option || "full";
    const code = body.code ? String(body.code).trim() : null;
    // A gift card used as well as a discount code (code holds the code).
    const giftCode = body.gift ? String(body.gift).trim() : null;
    // A second gift card on the same booking (e.g. a Christmas bonus card)
    const giftCode2 = body.gift2 ? String(body.gift2).trim() : null;
    // A Level 1 Online student's pass from BirdBox Learn: 50%, in their
    // own name and email, which cannot be changed at checkout
    const passToken = body.pass ? String(body.pass) : null;

    if (!slug) return json({ error: "Missing slug" }, 400);
    // Klarna was removed in September 2026 in favour of Pay monthly.
    if (!["full", "deposit", "plan"].includes(option)) {
      return json({ error: "Unknown payment option" }, 400);
    }
    const months = option === "plan" ? parseInt(body.months, 10) : 0;
    if (option === "plan" && !PLAN_MONTHS.includes(months)) {
      return json({ error: "Choose how many monthly payments" }, 400);
    }

    // ---- look up the course ------------------------------------
    const { data: raw, error } = await supabase
      .from("courses")
      .select("id, brand, type, level, language, title, summary, slug, price_cents, deposit_cents, currency, capacity, status, starts_at, city, country, grants_online_course")
      .eq("slug", slug)
      .single();

    if (error || !raw) return json({ error: "Course not found" }, 404);

    // A rand course is priced at its reduced price (31% off) from here
    // on, so the deposit, monthly payments and metadata all follow it.
    // See netlify/lib/local-price.mjs.
    const course = withLocalPrice(raw);

    if (course.status !== "published") {
      return json({ error: "This course is not open for registration" }, 409);
    }

    // ---- seats left (advisory: the DB trigger is the real gate) --
    const { count } = await supabase
      .from("registrations")
      .select("id", { count: "exact", head: true })
      .eq("course_id", course.id)
      .not("payment_status", "in", '("refunded","failed")')
      // Cancelled people have left the course, even if they were not refunded.
      .neq("status", "cancelled");

    if (count !== null && count >= course.capacity) {
      return json({ error: "This course is full" }, 409);
    }

    // ---- what the third checkout question should be -------------
    // Stripe allows three custom fields and two are already spoken
    // for by the participant's name. So a course that gives away an
    // online course asks which language they want it in; every other
    // course keeps asking about the prerequisite.
    const languages = course.grants_online_course
      ? await languagesFor(course)
      : [];

    // TGC Level 2 needs TGC Level 1 (Nathan, 20 Nov 2026): the booking page
    // has already checked their email (prereq-check). We lock that email
    // in and record what we found, so nothing needs asking at Stripe.
    let prereq = null;
    if (needsLevel1(course)) {
      prereq = readPrereqToken(body.prereq, course.slug);
      if (!prereq) return json({ error: "Please enter your email above first, so we can check your Level 1." }, 400);
      const answer = String(body.prereq_answer || "").trim().slice(0, 400);
      if (!prereq.found && !answer) return json({ error: "Please tell us where and when you did Level 1." }, 400);
      prereq.answer = answer;
    }

    const prerequisite = languages.length || prereq ? null : await prerequisiteFor(course);

    // ---- VAT for the venue's country ---------------------------
    const vat = await vatForCourse(course);

    // ---- price, after any discount -----------------------------
    let full = course.price_cents;
    let discountCents = 0;
    let appliedCode = null;
    let gift = null; let gift2 = null;
    let deposit = course.deposit_cents || Math.round(full * DEPOSIT_RATE);

    let codeOff = 0;
    let locked = null;
    if (passToken) {
      const priced = await priceWithPass(course, passToken);
      if (priced.error) return json({ error: priced.error }, 409);
      full = priced.total;
      discountCents = priced.discount;
      deposit = priced.deposit;
      appliedCode = priced.row.code;
      codeOff = priced.discount;
      locked = priced.pass;
    } else if (code || giftCode) {
      const priced = await priceWithDiscount(course, code, giftCode, giftCode2);
      if (priced.error) return json({ error: priced.error }, 409);
      full = priced.total;
      discountCents = priced.discount;
      deposit = priced.deposit;
      appliedCode = priced.row.code;
      gift = priced.gift || null;
      gift2 = priced.gift2 || null;
      codeOff = priced.codeDiscount || 0;
      // Nothing left to pay goes through free-registration, never
      // Stripe, which cannot take a zero payment.
      if (priced.free) return json({ error: "Your codes cover the whole price. Reload the page and apply them again to register." }, 409);
    }

    // Klarna cannot save a card, so it is full payment only.
    // Klarna pays us upfront and carries the customer's credit risk.
    // Monthly payments: the first payment today, then equal monthly
    // payments, the last one taking any rounding.
    let planParts = [];
    let planFirst = 0;
    let planRate = 0;
    if (option === "plan") {
      if (course.type === "workshop") return json({ error: "Monthly payments are not available on workshops" }, 409);
      const daysToGo = (new Date(course.starts_at) - Date.now()) / 86400000;
      const rate = daysToGo < PLAN_LATE_DAYS ? PLAN_FIRST_RATE_LATE : PLAN_FIRST_RATE;
      planRate = rate;
      planFirst = Math.round(full * rate);
      const rest = full - planFirst;
      const each = Math.floor(rest / months);
      const today = new Date().toISOString().slice(0, 10);
      for (let i = 1; i <= months; i++) {
        planParts.push({ n: i, cents: i === months ? rest - each * (months - 1) : each, due: addMonths(today, i) });
      }
      if (rest <= 0 || each <= 0) return json({ error: "Monthly payments are not available on this course" }, 409);
    }

    const payingNow = option === "deposit" ? deposit : option === "plan" ? planFirst : full;
    const balance = option === "deposit" ? full - deposit : option === "plan" ? full - planFirst : 0;

    if (option === "deposit" && balance <= 0) {
      return json({ error: "Deposit is not available on this course" }, 409);
    }

    // Balance date: BALANCE_DAYS_BEFORE ahead of the start, but never
    // in the past — a late booking is charged the next day instead.
    let balanceDueAt = null;
    if (balance > 0) {
      const due = new Date(course.starts_at);
      due.setDate(due.getDate() - BALANCE_DAYS_BEFORE);
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      balanceDueAt = (due > tomorrow ? due : tomorrow).toISOString();
    }

    // ---- the online course, added to the same payment ----------
    // Not with a BirdBox Learn pass: they already have it.
    let bolt = null;
    if (body.online && !locked) {
      const today = new Date().toISOString().slice(0, 10);
      bolt = await quoteBoltOn({
        course, asked: body.online, option, months, rate: planRate,
        dates: planParts.map((p) => p.due), addMonths, today,
      });
      if (bolt.error) return json({ error: bolt.error }, 400);
    }

    // ---- the seminar tee, added to the same payment -------------
    let tee = null;
    if (body.tee) {
      tee = quoteTee({ tee: seminarTee(course), asked: body.tee, currency: course.currency, lang, vat: await vatList() });
      if (tee.error) return json({ error: tee.error }, 400);
    }

    const currency = course.currency.toLowerCase();
    const money = (cents) =>
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: course.currency,
        maximumFractionDigits: 0,
      }).format(cents / 100);

    const lineName =
      option === "deposit" ? (es ? es.depositName(course.title) : `${course.title} — deposit`)
      : option === "plan" ? (es ? es.planName(course.title) : `${course.title} — first payment`) : course.title;

    const notes = [];
    if (option === "deposit") {
      notes.push(es ? es.depositNote(money(balance), BALANCE_DAYS_BEFORE) :
        `Deposit. The remaining ${money(balance)} is charged automatically ${BALANCE_DAYS_BEFORE} days before the course.`
      );
    }
    if (option === "plan") {
      notes.push(es ? es.planNote(months, money(planParts[0].cents), nice(planParts[0].due, lang)) :
        `First payment. Then ${months} monthly payments of about ${money(planParts[0].cents)}, taken automatically from this card starting ${nice(planParts[0].due)}. 0% interest — the same total as paying in full.`
      );
    }
    if (course.local_discount_percent) {
      notes.push(es ? es.localNote(course.local_discount_percent, money(course.list_price_cents)) : `Reduced by ${course.local_discount_percent}% from ${money(course.list_price_cents)} to allow for the exchange rate.`);
    }
    // gift.shown is what the card pays in the course's currency (a card
    // in another currency is converted); gift.covered is in the card's.
    const giftPays = gift ? (gift.shown ?? gift.covered) : 0;
    if (gift && appliedCode !== gift.code) {
      notes.push(es ? es.codeGift(appliedCode, money(codeOff), gift.code, money(giftPays)) : `Code ${appliedCode} applied — ${money(codeOff)} off. Gift card ${gift.code} pays ${money(giftPays)} including VAT; the rest is paid here.`);
    } else if (gift) {
      notes.push(es ? es.gift(gift.code, money(giftPays)) : `Gift card ${gift.code} pays ${money(giftPays)} including VAT; the rest is paid here.`);
    } else if (locked) {
      notes.push(es ? es.pass(money(discountCents), locked.first, locked.last) : `Level 1 Online student: ${money(discountCents)} off. Booked for ${locked.first} ${locked.last}.`);
    } else if (appliedCode) {
      notes.push(es ? es.code(appliedCode, money(discountCents)) : `Code ${appliedCode} applied — ${money(discountCents)} off.`);
    }
    // Prices are quoted "+ VAT" on the site, so say what is being added.
    // Built from the rate, not from vat_rates.label — the labels
    // already read "VAT 19%", which would double the percentage.
    if (vat) {
      notes.push(es ? es.vat(vat.percentText) : `VAT at ${vat.percentText} is added at checkout.`);
    }
    if (!notes.length && course.summary) notes.push(course.summary);

    const origin = req.headers.get("origin") || process.env.SITE_URL;

    // ---- the questions we ask at checkout ----------------------
    const customFields = locked ? [] : [
      {
        key: "firstname",
        label: { type: "custom", custom: es ? es.first : "Participant first name" },
        type: "text",
        optional: false,
      },
      {
        key: "lastname",
        label: { type: "custom", custom: es ? es.last : "Participant last name" },
        type: "text",
        optional: false,
      },
    ];

    // Which language they want their free online course in. No option
    // is pre-selected — a default here would be clicked past, and the
    // wrong language means unenrolling and losing their progress.
    if (languages.length) {
      customFields.push({
        key: "lwlanguage",
        label: {
          type: "custom",
          custom: clip(es ? es.onlineLang : "Language for your supporting online course"),
        },
        type: "dropdown",
        optional: false,
        dropdown: {
          options: languages.map((l) => ({
            label: clip(l.label || l.language),
            value: l.language,
          })),
        },
      });
    }

    // A prerequisite cannot be enforced, but it can be declared —
    // which gives us a record and flags anyone who needs approving.
    // Only asked where the language question is not.
    if (prerequisite) {
      customFields.push({
        key: "prereq",
        label: {
          type: "custom",
          custom: clip(es ? es.prereq(prerequisite) : `Completed ${prerequisite} within 5 years?`),
        },
        type: "dropdown",
        optional: false,
        dropdown: {
          options: [
            { label: es ? es.yes : "Yes", value: "yes" },
            { label: es ? es.notYet : "Not yet - please contact me", value: "no" },
          ],
        },
      });
    }

    // ---- the line item, with the venue's tax rate if we have one -
    const lineItem = {
      quantity: 1,
      price_data: {
        currency,
        unit_amount: payingNow,
        product_data: {
          name: lineName,
          description: notes.join(" ") || undefined,
        },
      },
    };

    // Fixed tax rate, exclusive — added on top of the quoted price.
    // Omitted entirely outside the EU and UK, which is deliberate:
    // Australia and Canada are unresolved and stay untaxed for now.
    if (vat) {
      lineItem.tax_rates = [vat.stripe_tax_rate_id];
    }

    // ---- build the Checkout session ----------------------------
    const session = {
      mode: "payment",

      // Klarna gets its own session; card sessions stay card-only so
      // the three choices on the page stay distinct.
      payment_method_types: option === "klarna" ? ["klarna"] : ["card"],

      // always create a Stripe Customer — without one there is no
      // saved card, and the balance cannot be charged later
      customer_creation: "always",

      consent_collection: {
        terms_of_service: "required",
      },
      custom_text: {
        terms_of_service_acceptance: {
          message: (es ? es.terms :
            "I have read and agree to the BirdBox Coaching terms of sale and the assumption of risk and waiver of liability.") +
            (bolt ? " " + boltOnTerms(lang) : ""),
        },
      },

      custom_fields: customFields,

      line_items: [lineItem, ...(bolt ? [boltOnLineItem(bolt, currency, lang)] : []), ...(tee ? tee.lines : [])],

      payment_intent_data: {
        description: `${course.brand.toUpperCase()} — ${course.title}`,
      },

      phone_number_collection: { enabled: true },
      billing_address_collection: "required",

      // everything the webhook needs to write the registration row
      metadata: {
        course_id: course.id,
        course_slug: course.slug,
        brand: course.brand,
        waiver_version: WAIVER_VERSION,
        payment_option: option,
        amount_paid_cents: String(payingNow),
        balance_cents: String(balance),
        balance_due_at: option === "deposit" ? (balanceDueAt || "") : "",
        plan_months: option === "plan" ? String(months) : "",
        // e.g. "1:12750:2026-10-30|2:12750:2026-11-30" — read by the webhook
        plan_parts: option === "plan" ? planParts.map((x) => `${x.n}:${x.cents}:${x.due}`).join("|") : "",
        full_price_cents: String(course.price_cents),
        discount_code: appliedCode || "",
        discount_cents: String(discountCents),
        // A gift card paying part of it: the webhook takes gift_cents
        // (VAT included, in the CARD's currency, which differs from the
        // course's only for a converted card on a rand course) off it.
        gift_card_id: gift ? gift.id : "",
        gift_code: gift ? gift.code : "",
        gift_cents: gift ? String(gift.covered) : "",
        // The VAT inside what the card paid, for the gift card VAT report.
        gift_vat_country: gift ? (course.country || "").trim().toUpperCase() : "",
        gift_vat_percent: gift ? String(vat ? vat.percent : 0) : "",
        gift2_card_id: gift2 ? gift2.id : "",
        gift2_code: gift2 ? gift2.code : "",
        gift2_cents: gift2 ? String(gift2.covered) : "",
        prerequisite: prerequisite || "",
        // the Level 1 check on the booking page (TGC Level 2)
        prereq_checked: prereq ? (prereq.found ? "found" : "not_found") : "",
        prereq_answer: prereq && !prereq.found ? prereq.answer : "",

        // The webhook reads this to decide whether to enrol anyone in
        // LearnWorlds. Blank means no free online course.
        grants_online_course: course.grants_online_course ? "yes" : "",
        online_languages: languages.map((l) => l.language).join(","),

        // VAT is recorded on the session so the registration row and
        // any later balance charge can reuse exactly the same rate.
        vat_country: vat ? vat.code : "",
        vat_rate_id: vat ? vat.stripe_tax_rate_id : "",
        vat_percent: vat ? String(vat.percent) : "",

        // A BirdBox Learn pass: the seat is in this name and email
        locked_first: locked ? locked.first : "",
        locked_last: locked ? locked.last : "",
        locked_email: locked ? locked.email : "",

        // the online course added to this booking, if any
        ...(bolt ? bolt.metadata : {}),
        // and the tee
        ...(tee ? tee.metadata : {}),
      },

      success_url: `${origin}${langPath}/registration-complete/?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}${langPath}/c/${course.slug}/`,
    };
    if (lang) {
      session.locale = STRIPE_LOCALE[lang] || lang;
      // the emails after booking go out in this language too
      session.metadata.site_language = lang;
    }

    // their own email, which Stripe then shows but does not let them change
    if (locked) session.customer_email = locked.email;
    // the email they checked their Level 1 with
    else if (prereq) session.customer_email = prereq.email;

    // ---- the invoice -------------------------------------------
    // Created automatically for every venue country except those on
    // NO_AUTO_INVOICE. The participant's name goes in the description
    // so an invoice for a coach booked by their gym owner names the
    // right person, not the cardholder — but the custom fields are
    // only known after payment, so this carries the course and the
    // buyer sorts the rest.
    const venueCountry = (course.country || "").trim().toUpperCase();
    if (!NO_AUTO_INVOICE.includes(venueCountry)) {
      session.invoice_creation = {
        enabled: true,
        invoice_data: {
          description:
            option === "deposit"
              ? `Deposit — ${course.title}`
              : option === "plan"
                ? `First payment — ${course.title} (then ${months} monthly payments)`
                : course.title,
          metadata: {
            course_id: course.id,
            course_slug: course.slug,
            payment_option: option,
            discount_code: appliedCode || "",
          },
        },
      };
    }

    // Only card payments can be saved for the balance charge.
    if (option !== "klarna") {
      session.payment_intent_data.setup_future_usage = "off_session";
    }

    if (option === "plan") {
      const plusVat = vat ? (es ? es.plusVat : " plus VAT") : "";
      session.custom_text.submit = es ? { message: es.planSubmit(money(planFirst), plusVat, money(balance), months, planParts.map((x) => money(x.cents) + " " + es.on + " " + nice(x.due, lang)).join(", ")).slice(0, 1200) } : {
        message: `You are paying ${money(planFirst)}${plusVat} today. The remaining ${money(balance)}${plusVat} is taken from this card in ${months} monthly payments (${planParts.map((x) => money(x.cents) + " on " + nice(x.due)).join(", ")}). 0% interest: you pay exactly the same total as paying in full. This is a commitment to pay the full course fee.`.slice(0, 1200),
      };
    }

    if (option === "deposit") {
      const plusVat = vat ? (es ? es.plusVat : " plus VAT") : "";
      session.custom_text.submit = es ? { message: es.depositSubmit(money(deposit), plusVat, money(balance), BALANCE_DAYS_BEFORE) } : {
        message: `You are paying a deposit of ${money(deposit)}${plusVat}. The remaining ${money(balance)}${plusVat} will be charged to this card ${BALANCE_DAYS_BEFORE} days before the course starts.`,
      };
    }

    if (bolt || tee) {
      session.payment_intent_data.metadata = { course_id: course.id, ...(bolt ? bolt.intentMetadata : {}), ...(tee ? tee.intentMetadata : {}) };
    }
    if (bolt) {
      // cents shown when there are any: these are smaller amounts
      const exact = (cents) => new Intl.NumberFormat("en", {
        style: "currency", currency: course.currency, minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2,
      }).format(cents / 100);
      const about = boltOnSubmit(bolt, exact, lang);
      session.custom_text.submit = { message: [session.custom_text.submit?.message, about].filter(Boolean).join("\n\n").slice(0, 1200) };
    }

    const created = await stripe.checkout.sessions.create(session);
    return json({ url: created.url });
  } catch (err) {
    // Stripe's own message is far more useful than a generic one when
    // a field is malformed, so pass it back rather than swallowing it.
    console.error("create-checkout failed:", err);
    return json({ error: err.message || "Could not start checkout" }, 500);
  }
};

// Place of supply for admission to a physical event is the venue's
// country. Returns null when we have no rate for it, which means no
// tax is charged — the current behaviour everywhere outside EU/UK.
// A country flagged seminars_exempt (Ireland: live seminars there are
// VAT exempt) also returns null; its rate still applies to online
// courses, which read vat_rates separately.
async function vatForCourse(course) {
  const code = (course.country || "").trim().toUpperCase();
  if (!code) return null;

  const { data, error } = await supabase
    .from("vat_rates")
    .select("country, code, rate, stripe_tax_rate_id, label, seminars_exempt")
    .eq("code", code)
    .maybeSingle();

  if (error || !data || !data.stripe_tax_rate_id || data.seminars_exempt) return null;

  // rate may be stored as 19 or as 0.19 — treat anything at or below
  // 1 as a fraction so both spellings give 19%.
  const raw = Number(data.rate);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const percent = raw <= 1 ? raw * 100 : raw;

  return {
    code: data.code,
    country: data.country,
    stripe_tax_rate_id: data.stripe_tax_rate_id,
    percent,
    percentText: `${Number(percent.toFixed(2))}%`,
    label: data.label || "VAT",
  };
}

// The languages the free online course is available in, for this
// brand and level. Returns an empty list if nothing is set up, which
// means no question is asked and nothing is given away — a missing
// row should never block a sale.
async function languagesFor(course) {
  const lvl = String(course.level == null ? "" : course.level).replace(/\D/g, "");
  if (!lvl) return [];

  const { data, error } = await supabase
    .from("learnworlds_products")
    .select("language, label, product_id, active, level, brand")
    .eq("brand", course.brand)
    .eq("active", true);

  if (error) {
    console.error("Could not load online course languages:", error.message);
    return [];
  }

  return (data || [])
    .filter((r) => String(r.level || "").replace(/\D/g, "") === lvl && r.product_id)
    .sort((a, b) => String(a.label || a.language).localeCompare(String(b.label || b.language)));
}

// Matches the same loose level/language rules the course page uses.
async function prerequisiteFor(course) {
  if (course.type === "workshop") return null;

  const { data } = await supabase
    .from("course_templates")
    .select("level, language, prerequisites")
    .eq("brand", course.brand)
    .eq("type", course.type);

  if (!data || !data.length) return null;

  const lvl = (v) => String(v == null ? "" : v).replace(/\D/g, "");
  const match = data.find((t) => lvl(t.level) === lvl(course.level)) || data[0];

  const pre = (match.prerequisites || "").trim();
  if (!pre || pre.toLowerCase() === "none") return null;
  return pre;
}

function clip(text) {
  return text.length <= LABEL_MAX ? text : text.slice(0, LABEL_MAX - 1) + "?";
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export default watch("create-checkout", __watched);
