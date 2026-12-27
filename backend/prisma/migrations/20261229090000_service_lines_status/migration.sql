-- Services, part 2: a service the customer asked for that the technician hasn't answered yet.
-- On its own, because PostgreSQL can't use a new enum value in the transaction that adds it.
ALTER TYPE "QuoteStatus" ADD VALUE 'asked' BEFORE 'sent';
