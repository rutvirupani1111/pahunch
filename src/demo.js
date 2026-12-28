// The demo space a visitor gets: a Mumbai night shelter, a Palghar village school, a community kitchen,
// a caterer with surplus food, a pickup already on the way, and a donor's society team. Every name is
// invented and every organisation is marked as a demo. Times are relative to now, so the food countdown
// is always live. The whole space is deleted after 24 hours.
import { randomId } from './util.js';

export const DEMO_ROLES = ['ngo', 'school', 'donor', 'caterer', 'volunteer', 'reviewer'];

const TEXT = {
  en: {
    bags: ['School bags', 'bags', 'For class 5. Medium size, two compartments.', 'Class 5 students, Wada'],
    notebooks: ['Notebooks, 200 pages', 'notebooks', 'Single ruled.', 'Classes 3 to 7'],
    bottles: ['Steel water bottles', 'bottles', '750 ml or 1 litre.', 'All 30 students of class 4'],
    raincoats: ['Raincoats for children', 'raincoats', 'Ages 8 to 12. Mixed sizes.', 'Students who walk from the hamlets'],
    blankets: ['Blankets', 'blankets', 'Single size, warm. New or clean.', 'Families staying at the shelter'],
    rice: ['Rice', 'bags of 25 kg', 'Any regular rice.', 'Shelter kitchen, about 90 meals a day'],
    soap: ['Soap bars', 'bars', 'Bathing soap, any brand.', 'Families staying at the shelter'],
    pads: ['Sanitary pads', 'packs', 'Regular size, packs of 8.', 'Girls at our evening study centre'],
    schoolDrop: 'Zilla Parishad School, Wada, Palghar 421303',
    schoolTime: 'Mon to Sat, 10 am to 4 pm',
    ashaDrop: 'Asha Ghar, Plot 14, Marol Naka, Andheri East, Mumbai 400059',
    ashaTime: 'Every day, 9 am to 7 pm',
    f1: 'Veg pulao, dal tadka, roti', f2: 'Paneer butter masala, jeera rice, gulab jamun', f3: 'Veg biryani, raita', f4: 'Idli, sambar, chutney', f5: 'Chole, rice, puri',
    ashaAbout: 'Night shelter for homeless families near Marol. 60 beds, a kitchen, and a study room for children.',
    schoolAbout: 'Government primary school for 210 children from Wada and nearby hamlets.',
    rotiAbout: 'Free evening meals for daily-wage workers near Andheri station.',
    nayiAbout: 'Evening study centre for girls in Kalwa.',
    teamAbout: 'Residents of Sagar Heights giving together.',
  },
  hi: {
    bags: ['स्कूल बैग', 'बैग', 'कक्षा 5 के लिए। मीडियम साइज़, दो खाने।', 'कक्षा 5 के बच्चे, वाडा'],
    notebooks: ['कॉपियाँ, 200 पेज', 'कॉपियाँ', 'एक लाइन वाली।', 'कक्षा 3 से 7'],
    bottles: ['स्टील की पानी की बोतलें', 'बोतलें', '750 ml या 1 लीटर।', 'कक्षा 4 के सभी 30 बच्चे'],
    raincoats: ['बच्चों के रेनकोट', 'रेनकोट', '8 से 12 साल। अलग-अलग साइज़।', 'पाड़ों से पैदल आने वाले बच्चे'],
    blankets: ['कंबल', 'कंबल', 'सिंगल साइज़, गरम। नया या साफ़।', 'शेल्टर में रहने वाले परिवार'],
    rice: ['चावल', '25 kg की बोरियाँ', 'कोई भी सामान्य चावल।', 'शेल्टर की रसोई, रोज़ लगभग 90 लोगों का खाना'],
    soap: ['नहाने का साबुन', 'साबुन', 'कोई भी ब्रांड।', 'शेल्टर में रहने वाले परिवार'],
    pads: ['सैनिटरी पैड', 'पैकेट', 'रेगुलर साइज़, 8 वाले पैकेट।', 'हमारे शाम के पढ़ाई केंद्र की लड़कियाँ'],
    schoolDrop: 'ज़िला परिषद शाला, वाडा, पालघर 421303',
    schoolTime: 'सोम से शनि, सुबह 10 से शाम 4',
    ashaDrop: 'आशा घर, प्लॉट 14, मरोल नाका, अंधेरी ईस्ट, मुंबई 400059',
    ashaTime: 'रोज़, सुबह 9 से शाम 7',
    f1: 'वेज पुलाव, दाल तड़का, रोटी', f2: 'पनीर बटर मसाला, जीरा राइस, गुलाब जामुन', f3: 'वेज बिरयानी, रायता', f4: 'इडली, सांभर, चटनी', f5: 'छोले, चावल, पूरी',
    ashaAbout: 'मरोल के पास बेघर परिवारों के लिए रात का शेल्टर। 60 बिस्तर, रसोई और बच्चों के लिए पढ़ाई का कमरा।',
    schoolAbout: 'वाडा और आसपास के पाड़ों के 210 बच्चों का सरकारी प्राथमिक स्कूल।',
    rotiAbout: 'अंधेरी स्टेशन के पास दिहाड़ी मज़दूरों के लिए मुफ़्त शाम का खाना।',
    nayiAbout: 'कलवा में लड़कियों के लिए शाम का पढ़ाई केंद्र।',
    teamAbout: 'सागर हाइट्स के निवासी, मिलकर देते हैं।',
  },
};

export function seedDemo(space, lang = 'en') {
  const T = TEXT[lang] || TEXT.en;
  const now = Date.now();
  const at = (minutes) => new Date(now + minutes * 60000).toISOString();
  const dayOffset = (days) => new Date(now + days * 86400000).toISOString().slice(0, 10);
  const tag = randomId('', 4);
  const id = (p) => randomId(p);
  const st = [];
  const q = (sql, params) => st.push([sql, params]);

  // People
  const U = {
    ngo: id('u'), school: id('u'), donor: id('u'), caterer: id('u'), volunteer: id('u'), reviewer: id('u'),
    kitchen: id('u'), pending: id('u'), priya: id('u'), kavita: id('u'),
  };
  const people = [
    [U.ngo, 'Meera Kulkarni', 'ngo', '9820000001', 'Mumbai', 'Andheri East', ''],
    [U.school, 'Sunita Patil', 'school', '9820000002', 'Palghar', 'Wada', ''],
    [U.donor, 'Rohan Mehta', 'donor', '9820000003', 'Mumbai', 'Powai', 'Mehta family wedding'],
    [U.caterer, 'Prakash Shetty', 'caterer', '9820000004', 'Mumbai', 'Andheri West', 'Shree Ganesh Caterers'],
    [U.volunteer, 'Imran Shaikh', 'volunteer', '9820000005', 'Mumbai', 'Andheri East', ''],
    [U.reviewer, 'Platform reviewer', 'reviewer', '', 'Mumbai', '', ''],
    [U.kitchen, 'Farida Khan', null, '9820000006', 'Mumbai', 'Andheri West', ''],
    [U.pending, 'Anil Jadhav', null, '9820000007', 'Thane', 'Kalwa', ''],
    [U.priya, 'Priya Nair', null, '9820000008', 'Mumbai', 'Powai', ''],
    [U.kavita, 'Kavita Joshi', null, '9820000009', 'Mumbai', 'Bandra', ''],
  ];
  for (const [uid, name, role, phone, city, area, donorName] of people) {
    q(`insert into users (id, space, name, phone, lang, demo_role, city, city_slug, area, donor_name) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [uid, space, name, phone, lang, role, city, city.toLowerCase(), area, donorName]);
  }

  // Organisations
  const O = { asha: id('o'), school: id('o'), roti: id('o'), nayi: id('o'), team: id('o') };
  const orgs = [
    [O.asha, 'ngo', `demo-${tag}-asha-ghar`, 'Asha Ghar Night Shelter', 'trust', 'Mumbai', 'Andheri East', T.ashaDrop, '9820000001', T.ashaAbout, true, true, true, 120, 40, 'DEMO/2016/0000001', 'DEMO-12A-0001', 'DEMO-80G-0001', 19.1136, 72.879, 'verified', U.ngo, -60 * 24 * 40],
    [O.school, 'ngo', `demo-${tag}-zp-school-wada`, 'Zilla Parishad School, Wada', 'school', 'Palghar', 'Wada', T.schoolDrop, '9820000002', T.schoolAbout, true, false, false, 0, 0, '', '', '', 19.653, 73.136, 'verified', U.school, -60 * 24 * 30],
    [O.roti, 'ngo', `demo-${tag}-roti-ghar`, 'Roti Ghar Community Kitchen', 'society', 'Mumbai', 'Andheri West', 'Near Andheri station, west side, Mumbai 400058', '9820000006', T.rotiAbout, false, true, true, 60, 20, 'DEMO/2019/0000002', '', '', 19.1197, 72.8464, 'verified', U.kitchen, -60 * 24 * 20],
    [O.nayi, 'ngo', `demo-${tag}-nayi-disha`, 'Nayi Disha Foundation', 'section8', 'Thane', 'Kalwa', 'Kalwa West, Thane 400605', '9820000007', T.nayiAbout, true, false, false, 0, 0, 'DEMO/2024/0000003', '', '', null, null, 'pending', U.pending, -60 * 5],
    [O.team, 'team', `demo-${tag}-sagar-heights`, 'Sagar Heights Residents', 'society', 'Mumbai', 'Powai', '', '', T.teamAbout, false, false, false, 0, 0, '', '', '', null, null, 'active', U.donor, -60 * 24 * 15],
  ];
  for (const o of orgs) {
    const [oid, kind, slug, name, type, city, area, address, phone, about, items, cooked, ration, capP, capK, darpan, r12a, r80g, lat, lng, status, by, ago] = o;
    q(`insert into orgs (id, space, kind, slug, name, org_type, city, city_slug, area, address, phone, about, accepts_items, accepts_cooked, accepts_ration,
        cap_plates, cap_kg, darpan_id, reg_12a, reg_80g, lat, lng, status, created_by, created_at, reviewed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
    [oid, space, kind, slug, name, type, city, city.toLowerCase(), area, address, phone, about, items, cooked, ration, capP, capK, darpan, r12a, r80g, lat, lng, status, by, at(ago), status === 'verified' ? at(ago + 600) : null]);
  }
  const members = [
    [O.asha, U.ngo, 'admin', 'none', 'Andheri East', ''],
    [O.asha, U.volunteer, 'volunteer', 'bike', 'Andheri East', 'Evenings after 6 pm, weekends'],
    [O.school, U.school, 'admin', 'none', 'Wada', ''],
    [O.roti, U.kitchen, 'admin', 'car', 'Andheri West', ''],
    [O.nayi, U.pending, 'admin', 'none', 'Kalwa', ''],
    [O.team, U.donor, 'admin', 'none', '', ''],
    [O.team, U.priya, 'member', 'none', '', ''],
  ];
  for (const m of members) q('insert into members (org_id, user_id, role, vehicle, area, availability) values ($1,$2,$3,$4,$5,$6)', m);

  // Needs and pledges
  const N = {};
  const need = (key, org, by, cat, qty, pledged, received, status, neededDays, drop, time, ago) => {
    N[key] = id('n');
    const [title, unit, spec, forWhom] = T[key];
    q(`insert into needs (id, space, org_id, title, category, quantity, unit, spec, for_whom, needed_by, dropoff, timings, pledged, received, status, created_by, created_at, closed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [N[key], space, org, title, cat, qty, unit, spec, forWhom, neededDays === null ? null : dayOffset(neededDays), drop, time, pledged, received, status, by, at(ago), status === 'fulfilled' ? at(ago + 60 * 24 * 6) : null]);
  };
  need('bags', O.school, U.school, 'education', 12, 7, 4, 'open', 21, T.schoolDrop, T.schoolTime, -60 * 24 * 9);
  need('notebooks', O.school, U.school, 'education', 60, 20, 0, 'open', 30, T.schoolDrop, T.schoolTime, -60 * 24 * 6);
  need('bottles', O.school, U.school, 'kitchen', 30, 30, 30, 'fulfilled', null, T.schoolDrop, T.schoolTime, -60 * 24 * 25);
  need('raincoats', O.school, U.school, 'clothing', 40, 0, 0, 'open', 45, T.schoolDrop, T.schoolTime, -60 * 24 * 2);
  need('blankets', O.asha, U.ngo, 'bedding', 40, 15, 10, 'open', 10, T.ashaDrop, T.ashaTime, -60 * 24 * 7);
  need('rice', O.asha, U.ngo, 'ration', 8, 2, 0, 'open', 14, T.ashaDrop, T.ashaTime, -60 * 24 * 4);
  need('soap', O.asha, U.ngo, 'hygiene', 200, 0, 0, 'open', 20, T.ashaDrop, T.ashaTime, -60 * 24);
  need('pads', O.nayi, U.pending, 'hygiene', 100, 0, 0, 'open', 30, 'Kalwa West, Thane 400605', 'Mon to Fri, 4 pm to 7 pm', -60 * 4);

  const P = {};
  let code = 0;
  const pledge = (key, needKey, org, donor, team, qty, method, status, receivedQty, ago, recvAgo) => {
    P[key] = id('p');
    code++;
    q(`insert into pledges (id, space, need_id, org_id, donor_id, team_id, qty, method, code, status, received_qty, received_at, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [P[key], space, N[needKey], org, donor, team, qty, method, `DEMO-${String(code).padStart(2, '0')}`, status, receivedQty, recvAgo === null ? null : at(recvAgo), at(ago)]);
  };
  pledge('bagsRohan', 'bags', O.school, U.donor, O.team, 4, 'courier', 'received', 4, -60 * 24 * 8, -60 * 24 * 3);
  pledge('bagsPriya', 'bags', O.school, U.priya, O.team, 3, 'courier', 'pledged', 0, -60 * 24 * 2, null);
  pledge('notebooksKavita', 'notebooks', O.school, U.kavita, null, 20, 'dropoff', 'pledged', 0, -60 * 24 * 1, null);
  pledge('bottlesRohan', 'bottles', O.school, U.donor, null, 10, 'dropoff', 'received', 10, -60 * 24 * 24, -60 * 24 * 20);
  pledge('bottlesKavita', 'bottles', O.school, U.kavita, null, 20, 'courier', 'received', 20, -60 * 24 * 23, -60 * 24 * 19);
  pledge('blanketsRohan', 'blankets', O.asha, U.donor, O.team, 5, 'dropoff', 'pledged', 0, -60 * 3, null);
  pledge('blanketsPriya', 'blankets', O.asha, U.priya, O.team, 10, 'dropoff', 'received', 10, -60 * 24 * 5, -60 * 24 * 4);
  pledge('riceKavita', 'rice', O.asha, U.kavita, null, 2, 'dropoff', 'pledged', 0, -60 * 24 * 2, null);

  // Food rescue
  const F = { f1: id('f'), f2: id('f'), f3: id('f'), f4: id('f'), f5: id('f') };
  const food = (key, donor, donorName, diet, qty, unit, remaining, cookedAgo, pickupIn, address, area, lat, lng, created) => {
    // Posts whose time ended days ago start closed, so a new visitor is not sent old "no one could take it" notes.
    q(`insert into food_posts (id, space, donor_id, donor_name, dishes, diet, qty, unit, remaining, cooked_at, pickup_by, address, area, city, city_slug, contact_phone, notes, lat, lng, created_at, outcome_sent)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'Mumbai','mumbai',$14,$15,$16,$17,$18,$19)`,
    [F[key], space, donor, donorName, T[key], diet, qty, unit, remaining, at(cookedAgo), at(pickupIn), address, area, '9820000004', key === 'f1' ? 'Ask for Prakash at the service gate.' : '', lat, lng, at(created), pickupIn < 0]);
  };
  food('f1', U.caterer, 'Shree Ganesh Caterers', 'veg', 80, 'plates', 0, -40, 80, 'Hall 2, Sai Palace Banquets, Link Road, Andheri West', 'Andheri West', 19.141, 72.831, -30);
  food('f2', U.caterer, 'Shree Ganesh Caterers', 'veg', 50, 'plates', 50, -15, 105, 'Sea Breeze Lawns, Juhu Tara Road, Juhu', 'Juhu', 19.1075, 72.8263, -8);
  food('f3', U.caterer, 'Shree Ganesh Caterers', 'veg', 120, 'plates', 0, -60 * 26, -60 * 23, 'Sai Palace Banquets, Link Road, Andheri West', 'Andheri West', 19.141, 72.831, -60 * 26 + 20);
  food('f4', U.caterer, 'Shree Ganesh Caterers', 'veg', 15, 'kg', 15, -60 * 74, -60 * 71, 'Shree Ganesh Caterers kitchen, Versova', 'Versova', 19.1351, 72.8146, -60 * 74 + 10);
  food('f5', U.donor, 'Mehta family wedding', 'veg', 60, 'plates', 0, -60 * 50, -60 * 47, 'Powai Lake Gardens, Powai', 'Powai', 19.1197, 72.9081, -60 * 50 + 15);

  const K = { k1: id('k'), k3: id('k'), k4: id('k'), k5: id('k') };
  const pickup = (key, post, org, by, qty, status, vol, acceptedAgo, pickedAgo, deliveredAgo, people, created) => {
    q(`insert into food_pickups (id, space, post_id, org_id, claimed_by, qty, status, volunteer_id, accepted_at, picked_at, delivered_at, people_served, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [K[key], space, F[post], org, by, qty, status, vol, acceptedAgo === null ? null : at(acceptedAgo), pickedAgo === null ? null : at(pickedAgo), deliveredAgo === null ? null : at(deliveredAgo), people, at(created)]);
  };
  pickup('k1', 'f1', O.asha, U.ngo, 80, 'on_way', U.volunteer, -10, null, null, null, -22);
  pickup('k3', 'f3', O.asha, U.ngo, 80, 'delivered', U.volunteer, -60 * 25, -60 * 24 - 30, -60 * 24 + 10, 76, -60 * 25 - 30);
  pickup('k4', 'f3', O.roti, U.kitchen, 40, 'delivered', U.kitchen, -60 * 25, -60 * 24 - 20, -60 * 24, 38, -60 * 25 - 20);
  pickup('k5', 'f5', O.asha, U.ngo, 60, 'delivered', U.volunteer, -60 * 49, -60 * 48, -60 * 47 - 20, 55, -60 * 49 - 30);

  // Proof pictures (drawings, clearly marked as demo pictures in the app)
  const photo = (org, by, refType, refId, src, isPublic, ago) => {
    q(`insert into photos (id, space, org_id, uploaded_by, ref_type, ref_id, vault, src, mime, is_public, created_at) values ($1,$2,$3,$4,$5,$6,'static',$7,'image/svg+xml',$8,$9)`,
      [id('h'), space, org, by, refType, refId, src, isPublic, at(ago)]);
  };
  photo(O.school, U.school, 'pledge', P.bagsRohan, '/img/demo/bags.svg', true, -60 * 24 * 3);
  photo(O.school, U.school, 'need', N.bottles, '/img/demo/bottles.svg', true, -60 * 24 * 19);
  photo(O.asha, U.ngo, 'pledge', P.blanketsPriya, '/img/demo/blankets.svg', true, -60 * 24 * 4);
  photo(O.asha, U.volunteer, 'pickup', K.k3, '/img/demo/pickup.svg', false, -60 * 24 - 30);
  photo(O.asha, U.volunteer, 'delivery', K.k3, '/img/demo/delivered.svg', true, -60 * 24 + 10);

  // Inbox
  const note = (uid, kind, params, link, ago, read = false) => {
    q('insert into inbox (user_id, kind, params, link, created_at, read_at) values ($1,$2,$3::jsonb,$4,$5,$6)', [uid, kind, JSON.stringify(params), link, at(ago), read ? at(ago + 1) : null]);
  };
  note(U.ngo, 'food_new', { donor: 'Shree Ganesh Caterers', qty: 50, unit: 'plates', area: 'Juhu', dishes: T.f2 }, `#/food/${F.f2}`, -8);
  note(U.ngo, 'food_accepted', { volunteer: 'Imran Shaikh', org: 'Asha Ghar Night Shelter', dishes: T.f1 }, `#/food/${F.f1}`, -10);
  note(U.ngo, 'pledge_new', { donor: 'Rohan Mehta', qty: 5, unit: T.blankets[1], item: T.blankets[0], code: 'DEMO-06' }, `#/pledge/${P.blanketsRohan}`, -180, true);
  note(U.school, 'pledge_new', { donor: 'Kavita Joshi', qty: 20, unit: T.notebooks[1], item: T.notebooks[0], code: 'DEMO-03' }, `#/pledge/${P.notebooksKavita}`, -60 * 24);
  note(U.school, 'pledge_new', { donor: 'Priya Nair', qty: 3, unit: T.bags[1], item: T.bags[0], code: 'DEMO-02' }, `#/pledge/${P.bagsPriya}`, -60 * 48, true);
  note(U.donor, 'proof_added', { org: 'Zilla Parishad School, Wada', item: T.bags[0] }, `#/pledge/${P.bagsRohan}`, -60 * 24 * 3);
  note(U.donor, 'pledge_received', { org: 'Zilla Parishad School, Wada', qty: 4, unit: T.bags[1], item: T.bags[0] }, `#/pledge/${P.bagsRohan}`, -60 * 24 * 3 - 5, true);
  note(U.caterer, 'food_accepted', { volunteer: 'Imran Shaikh', org: 'Asha Ghar Night Shelter', dishes: T.f1 }, `#/food/${F.f1}`, -10);
  note(U.caterer, 'food_claimed', { org: 'Asha Ghar Night Shelter', qty: 80, unit: 'plates', dishes: T.f1 }, `#/food/${F.f1}`, -22, true);
  note(U.volunteer, 'food_task', { org: 'Asha Ghar Night Shelter', qty: 80, unit: 'plates', area: 'Andheri West', dishes: T.f1 }, '#/food', -22, true);
  note(U.reviewer, 'org_review', { org: 'Nayi Disha Foundation', city: 'Thane' }, '#/admin', -60 * 5);

  return { statements: st, users: U };
}
