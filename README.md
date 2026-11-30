# PMS Middleware

Un intermediar între **HubOS** și API-ul unui PMS (**Guesty** sau **Hostaway**).
Cheia API a unui PMS dă acces la **tot** contul managerului, inclusiv la proprietăți
pe care nu trebuie să le vedem. Middleware-ul păstrează cheia originală și emite
**chei proprii**, fiecare limitată la proprietățile bifate pentru ea. O cheie emulează
contractul API-ului original (aceleași adrese, același token OAuth, aceleași forme de
răspuns), deci HubOS o folosește fără nicio schimbare de cod: în integrare se pune doar
alt Base URL și alt Token URL.

## Cum funcționează

1. Managerul (sau administratorul) intră în admin cu utilizatorul și parola din variabilele de mediu.
2. Adaugă **contul PMS**: cheia originală (Guesty: Client ID + secret; Hostaway: Account ID + API key).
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

Token-ul către PMS e emis o singură dată și păstrat (criptat) până expiră: Guesty permite
doar ~5 token-uri pe zi pentru un Client ID. Un refuz e ținut minte 30 de minute, ca să nu
fie cerut din nou la fiecare cerere.

Fiecare cerere a unei chei e jurnalizată (calea, răspunsul, rânduri primite de la PMS →
rânduri trimise, apeluri la PMS, durata) și apare pe pagina cheii. Jurnalul se păstrează 30 de zile.

## Deployment pe Vercel

1. Un proiect Vercel nou din acest repository (Framework: Next.js).
2. O bază Postgres (Neon, Vercel Postgres, Nile etc.). Tabelele se creează singure la prima cerere.
3. Variabilele de mediu (Production):

| Variabilă | Ce este |
| --- | --- |
| `DATABASE_URL` | Adresa bazei Postgres |
| `ADMIN_USER` | Utilizatorul administratorului |
| `ADMIN_PASSWORD` | Parola administratorului |
| `SESSION_SECRET` | Un șir aleatoriu lung (min. 16 caractere): semnează sesiunea și token-urile emise |
| `ENCRYPTION_KEY` | Un șir aleatoriu lung (min. 16 caractere): criptează cheile PMS. **Nu se mai schimbă** după prima folosire. |

Un șir aleatoriu: `openssl rand -base64 32`.

Schimbarea lui `SESSION_SECRET` invalidează sesiunile și toate token-urile emise (clienții
cer automat altele). Schimbarea lui `ENCRYPTION_KEY` face ilizibile cheile PMS salvate.

## Dezvoltare

```bash
pnpm install
cp .env.example .env.local   # completați valorile
pnpm dev                     # http://localhost:3000/admin
pnpm typecheck && pnpm lint && pnpm build
```

Testat local cu un Postgres și un PMS simulat (care aplică filtrele, paginarea și cursorul
pozițional `afterId` al Hostaway): fiecare mod de paginare al HubOS întoarce exact rezervările
și proprietățile permise, în ordinea PMS-ului. **Netestat încă pe un cont Guesty sau Hostaway
real.** În special, filtrul `$in` pe `listingId` la `/reservations` (Guesty) trebuie confirmat
pe contul real: jurnalul cheii arată „safety net dropped rows” dacă Guesty l-ar ignora.
