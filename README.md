# PMS Middleware

Un intermediar între **HubOS** și API-ul unui PMS (**Guesty**, **Hostaway** sau **PynBooking** - toate PMS-urile pe care le folosește HubOS).
Cheia API a unui PMS dă acces la **tot** contul managerului, inclusiv la proprietăți
pe care nu trebuie să le vedem. Middleware-ul păstrează cheia originală și emite
**chei proprii**, fiecare limitată la proprietățile bifate pentru ea. O cheie emulează
contractul API-ului original (aceleași adrese, același token OAuth, aceleași forme de
răspuns), deci HubOS o folosește fără nicio schimbare de cod: în integrare se pune doar
alt Base URL și alt Token URL.

## Cum funcționează

1. Managerul (sau administratorul) intră în admin cu utilizatorul și parola din variabilele de mediu.
2. Adaugă **contul PMS**: cheia originală (Guesty: Client ID + secret; Hostaway: Account ID + API key; PynBooking: Client ID + Client secret).
   Secretul se păstrează **criptat** (AES-256-GCM) și nu mai este afișat.
3. **Citește proprietățile** contului din PMS.
4. **Generează o cheie** pentru HubOS, bifând proprietățile pe care le vede.
   Client ID-ul și secretul se afișează **o singură dată**.
5. În HubOS, pe pagina integrării, cardul **Conexiune**: se alege **Prin middleware** și se
   pun Base URL-ul, Token URL-ul, Client ID-ul și secretul cheii.

Se pot genera oricâte chei pe un cont (de exemplu câte una pe hub), iar lista de
proprietăți a unei chei se poate schimba oricând. Revocarea unei chei oprește imediat
și token-urile deja emise.

## Ce adrese se pun în HubOS

| PMS | Base URL | Token URL |
| --- | --- | --- |
| Guesty | `https://<deployment>.vercel.app/guesty/v1` | `https://<deployment>.vercel.app/guesty/oauth2/token` |
| Hostaway | `https://<deployment>.vercel.app/hostaway/v1` | `https://<deployment>.vercel.app/hostaway/v1/accessTokens` |
| PynBooking | `https://<deployment>.vercel.app/pynbooking` | `https://<deployment>.vercel.app/pynbooking/access-token/generate` |

Pagina contului și pagina cheii le arată cu adresa reală a deployment-ului, gata de copiat.

## Ce filtrează

Doar citiri (`GET`, plus endpoint-ul de token); orice scriere primește 405, iar orice
cale nelistată mai jos primește 403.

**Guesty**
- `GET /listings`, `GET /reservations`: restricția intră în interogarea Guesty
  (`filters` cu `$in` pe `_id` / `listingId`), deci o pagină de `limit` rânduri rămâne
  o pagină de `limit` rânduri. Paginarea (`skip`, cheia `_id $gt`, filtrele de dată ale
  clientului) funcționează exact. Rândurile sunt verificate încă o dată la întoarcere.
- `GET /listings/{id}[/...]`, `GET /reservations/{id}`: 404 pentru o proprietate nepermisă.
- `GET /owners`: păstrează doar proprietarii cu cel puțin o proprietate permisă și le
  taie lista de proprietăți la cele permise.
- `GET /api/block-logs?listingId=`: doar pentru o proprietate permisă.

**Hostaway**
- `GET /listings`: lista proprietăților permise, paginată cu `limit` / `offset`.
- `GET /reservations`: Hostaway nu acceptă o listă de proprietăți, așa că middleware-ul
  parcurge paginile contului și păstrează rândurile permise până umple `limit`:
  - cu `afterId` (cursorul pozițional al Hostaway) continuă de la rândul cerut;
  - cu `offset`, offset-ul se socotește în rânduri permise, iar locul unde s-a oprit fiecare
    pagină e ținut minte o oră (`walk_cursor`), ca pagina N să nu reia paginile 0..N-1;
  - cu o singură proprietate permisă (sau un `listingId` cerut) interogarea merge direct, cu `listingId`.
  O parcurgere care nu umple pagina în timp **eșuează** (504), nu întoarce o pagină scurtă:
  o pagină scurtă înseamnă „sfârșitul” pentru client și l-ar putea face să creadă că restul
  rezervărilor au fost șterse.
- `GET /listings/{id}[/calendar]`, `GET /reservations/{id}`: 404 pentru o proprietate nepermisă.

**PynBooking** (toate apelurile sunt POST cu JSON, răspunsul în plicul `{status, requestId, data, error}`)
- `POST /api-client/room/list/`: doar camerele permise.
- `POST /api-client/reservation/find/`: PynBooking paginează cu un cursor și nu filtrează după cameră,
  așa că middleware-ul parcurge paginile contului și păstrează rezervările camerelor permise până
  umple `limit`. Cursorul întors e AL MIDDLEWARE-ULUI (`pyn_cursor`: cursorul PynBooking al paginii
  și câte rânduri din ea au fost deja trecute), deci pagina următoare continuă exact de unde s-a oprit.
- `POST /api-client/reservation/listReservationItems/`: doar pentru o rezervare dată deja acestei chei.
- `POST /be/hotel/info/`: doar pentru proprietatea (hotelul) unei camere permise.
- Orice alt endpoint: `403 access_validation_error`, ca la PynBooking pentru un endpoint neacordat cheii.

Token-ul către PMS e emis o singură dată și păstrat (criptat) până expiră: Guesty permite
doar ~5 token-uri pe zi pentru un Client ID. Un refuz e ținut minte 30 de minute, ca să nu
fie cerut din nou la fiecare cerere.

Fiecare cerere a unei chei e jurnalizată (calea, răspunsul, rânduri primite de la PMS →
rânduri trimise, apeluri la PMS, durata) și apare pe pagina cheii. Jurnalul se păstrează 30 de zile.

## Deployment pe Vercel

Proiectul Vercel NU are nevoie de o legătură permanentă cu acest repository: managerul își
face deploy-ul în contul lui Vercel, din codul de aici, pe una din trei căi.

**A. Din fișierul ZIP, fără Git** (nicio legătură cu GitHub)
1. Codul ca ZIP: pe GitHub, **Code → Download ZIP** (sau primit de la noi), dezarhivat.
2. În folderul dezarhivat, cu Node 20+:
   ```bash
   npx vercel@latest deploy --prod
   ```
   Vercel cere autentificarea în contul lui și creează proiectul (Framework: Next.js, detectat singur).
3. Variabilele de mai jos se pun în Vercel (Project → Settings → Environment Variables), apoi
   `npx vercel@latest deploy --prod` din nou. O versiune nouă a middleware-ului = același pas cu
   noul ZIP.

**B. Din repository-ul public, cu butonul Vercel** (cât timp repository-ul e public)
Deschideți
`https://vercel.com/new/clone?repository-url=https://github.com/hubosrepo/pms-middlewware&env=DATABASE_URL,ADMIN_USER,ADMIN_PASSWORD,SESSION_SECRET,ENCRYPTION_KEY`.
Vercel face o copie a codului în contul de Git al managerului și cere variabilele direct în pagină.
Copia nu mai are legătură cu repository-ul de aici: o versiune nouă se aduce de mână.

**C. Legat de repository** (doar pentru noi): un proiect Vercel importat din acest repository,
care se redeployează la fiecare push pe `main`.

Pe oricare cale:

1. Framework: Next.js (detectat singur), fără alte setări de build.
2. O bază de date Postgres pe **Nile** (vezi mai jos). Tabelele se creează singure la prima cerere.
3. Variabilele de mediu (Settings → Environment Variables, mediul Production):

| Variabilă | Ce este |
| --- | --- |
| `DATABASE_URL` | Adresa bazei Nile (connection string-ul Postgres) |
| `ADMIN_USER` | Utilizatorul administratorului |
| `ADMIN_PASSWORD` | Parola administratorului |
| `SESSION_SECRET` | Un șir aleatoriu lung (min. 16 caractere): semnează sesiunea și token-urile emise |
| `ENCRYPTION_KEY` | Un șir aleatoriu lung (min. 16 caractere): criptează cheile PMS. **Nu se mai schimbă** după prima folosire. |

Un șir aleatoriu: `openssl rand -base64 32`.

Schimbarea lui `SESSION_SECRET` invalidează sesiunile și toate token-urile emise (clienții
cer automat altele). Schimbarea lui `ENCRYPTION_KEY` face ilizibile cheile PMS salvate.

4. Redeploy după ce variabilele sunt salvate (Vercel le citește la build).

### Baza de date: Nile

1. Cont pe [thenile.dev](https://www.thenile.dev) → **Create database** (numele, de ex. `pms-middleware`,
   și o regiune în UE - `aws-eu-central-1`).
2. În baza creată: **Settings → Connection** (sau butonul **Connect**) → **Generate credentials**.
   Nile arată utilizatorul și parola o singură dată: copiați-le.
3. Alegeți conexiunea **Postgres** și copiați connection string-ul, de forma
   `postgres://<user>:<parola>@eu-central-1.db.thenile.dev:5432/pms-middleware`.
   Adăugați `?sslmode=require` la final dacă nu e deja.
4. Puneți-l în Vercel ca `DATABASE_URL` și faceți redeploy.
5. Deschideți `https://<deployment>.vercel.app/admin`: la prima cerere aplicația își creează singură
   tabelele (`schema_migrations` arată ce s-a aplicat). Nu e nevoie de nicio comandă SQL.

Tabelele middleware-ului sunt tabele obișnuite (fără `tenant_id`), pe care Nile le acceptă ca
„shared tables". Migrările folosesc doar forme pe care Nile le acceptă (`create table if not exists`,
`add column if not exists`, indexuri pe coloane simple) - o migrare nouă trebuie să rămână la ele
(Nile refuză blocurile `DO $$`, indexurile pe expresii și `alter column`).

## Dezvoltare

```bash
pnpm install
cp .env.example .env.local   # completați valorile
pnpm dev                     # http://localhost:3000/admin
pnpm typecheck && pnpm lint && pnpm build
```

Testat local cu un Postgres și un PMS simulat pentru fiecare PMS (care aplică filtrele, paginarea,
cursorul pozițional `afterId` al Hostaway și cursorul PynBooking): fiecare mod de paginare al HubOS întoarce exact rezervările
și proprietățile permise, în ordinea PMS-ului. **Netestat încă pe un cont Guesty, Hostaway sau
PynBooking real.** În special, filtrul `$in` pe `listingId` la `/reservations` (Guesty) trebuie confirmat
pe contul real: jurnalul cheii arată „safety net dropped rows” dacă Guesty l-ar ignora.
