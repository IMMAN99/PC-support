// A mail server that answers every command 300 ms late (started in reset-timing.test.ts).
process.env.SMTP_URL = "smtp://127.0.0.1:2599";
process.env.SMTP_FROM = "Poshtiban PC <no-reply@example.test>";
