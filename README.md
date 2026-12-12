# Pedicure Cleaning Log

Digital version of the "After Client / End of Day / Weekly Pedicure Equipment Cleaning and Disinfecting Log".
Node + Express + Postgres (Neon), plain HTML/JS frontend, PDF sheets via PDFKit.

## Run
    npm install
    cp .env.example .env     # set DATABASE_URL, JWT_SECRET, BASE_URL, SUPERADMIN_EMAIL/PASSWORD
    npm start                # http://localhost:3000

BASE_URL must be an address techs' phones can open (https in production), because QR codes encode it.

## Flow
1. SuperAdmin logs in, creates an Owner. Owner logs in, adds a business (name, license number, time zone), then Admins and Users.
2. A tech opens Stations & QR, creates a station (e.g. "2 of 6"), prints the QR, and sticks it on the chair.
3. Scanning the QR opens the log page (login first if needed). Tap "Log cleaning after client" to add a row with the real date/time, initials and After Client check.
4. At closing, "Confirm end-of-day cleaning" adds the End of Day check. On Saturdays, "Confirm weekly cleaning" adds the Weekly check. Each is a deliberate tap, once per day.
5. 54 rows fill a sheet (27 per column); it then closes as Full and a new one starts. Sheets open as PDF at any time (old ones too). Owners/admins see sheets grouped by tech.

## Roles
SuperAdmin: all businesses, can create owners/admins/users. Owner: own businesses, creates admins/users. Admin: assigned businesses, creates users. User: own stations and sheets.

## Notes
- Times are real scan times in the business's time zone. Entries are never auto-generated or back-filled.
- Before production: use HTTPS, set a strong JWT_SECRET, back up the database (Neon dashboard or pg_dump), and add login rate limiting.
