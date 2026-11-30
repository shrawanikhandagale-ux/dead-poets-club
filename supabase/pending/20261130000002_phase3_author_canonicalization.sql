-- =============================================================================
-- DPC Phase 3.3: Safe Author Canonicalization Migration (Explicit Mapping)
-- Target: public.authors and all 5 referencing foreign-key tables
--
-- Verified against live schema constraints & indexes:
--   - public.author_aliases(id, author_id, alias_name, alias_type, created_at)
--       UNIQUE uq_author_alias (author_id, alias_name)
--   - public.external_identifiers(id, source_id, author_id, work_id, edition_id,
--       external_key, verified, last_verified_at, created_at, identifier_type)
--       UNIQUE uq_provider_external_key (source_id, external_key)
--       (uq_ext_id_author dropped so one canonical author can hold multiple
--        provider IDs from the same source, e.g. Gutenberg pg_auth_* keys)
--   - public.work_authors(work_id, author_id, role, display_order)
--       PRIMARY KEY (work_id, author_id, role)
--   - public.edition_contributors(id, edition_id, author_id, role, display_order, created_at)
--       UNIQUE uq_edition_contributor (edition_id, author_id, role)
--   - public.quotes(id, work_id, author_id, ...)
--       FK quotes_author_id_fkey ON DELETE SET NULL
-- =============================================================================

BEGIN;

-- Allow a canonical author to hold multiple external_identifiers from the same
-- provider (e.g. multiple Project Gutenberg pg_auth_* IDs), while preserving
-- global uniqueness per (source_id, external_key) via uq_provider_external_key.
DROP INDEX IF EXISTS public.uq_ext_id_author;

CREATE TEMP TABLE _author_merge_map (
    dup_id       UUID PRIMARY KEY,
    canonical_id UUID NOT NULL,
    group_label  TEXT NOT NULL,
    CHECK (dup_id <> canonical_id)
) ON COMMIT DROP;

INSERT INTO _author_merge_map (dup_id, canonical_id, group_label) VALUES
    -- 1. Albert Camus (canonical seed + OL27479A, shared work: The Stranger 1942)
    ('3a34c8ed-d90e-4abe-98cc-a3e6b3e5e9cb', '7909147b-f044-4557-b7a7-24c2e8490017', 'albert camus'),

    -- 2. Alexandre Dumas (canonical seed + pg_auth_1184 + pg_auth_1257, 1802-1870)
    ('b59ce985-f643-404e-be50-1427f4a587e7', '9ca0ea74-50e4-4db8-bfb6-38c4c87dd0d9', 'alexandre dumas'),
    ('9f2d4a56-e58c-4000-83bc-5f662b3094cc', '9ca0ea74-50e4-4db8-bfb6-38c4c87dd0d9', 'alexandre dumas'),

    -- 3. Bram Stoker (canonical seed + pg_auth_345, shared work: Dracula 1897)
    ('a2eb8b34-6bc6-4784-a727-508949cd5bfa', '82403b77-8017-4053-931b-481d899aeef8', 'bram stoker'),

    -- 4. Charles Dickens (pg_auth_1400 + pg_auth_98, 1812-1870)
    ('be865760-2890-4ae2-b534-031aaec47267', 'c6932f94-1a0a-4e35-a4ef-a970fb08aee2', 'charles dickens'),

    -- 5. Charlotte Brontë (canonical seed + pg_auth_1260, shared work: Jane Eyre 1847)
    ('e19916f6-a3d3-4a91-a4c8-76711f791880', '17b8b828-0a9b-417f-9863-05163335243c', 'charlotte bronte'),

    -- 6. Edgar Allan Poe (pg_auth_932 + pg_auth_17192, 1809-1849)
    ('0a6bfd50-3566-4ea3-acda-07172f51d7f8', '6f54d13e-cbce-4526-82bc-a3c11d668905', 'edgar allan poe'),

    -- 7. Emily Brontë (canonical seed + pg_auth_768, shared work: Wuthering Heights 1847)
    ('b5256cb0-6da0-439f-964b-05fbf6b9126a', 'fb439e03-7e61-4e66-831e-fb89aa490d58', 'emily bronte'),

    -- 8. Franz Kafka (canonical seed + OL22242A, shared work: The Metamorphosis 1915)
    ('20f807bc-1584-4ab6-9a38-1dbc7990a1bb', '65601d93-ddae-4815-bbee-ac9d8e5ddcc1', 'franz kafka'),

    -- 9. Friedrich Nietzsche (pg_auth_4363 + pg_auth_1998, 1844-1900)
    ('e76f35fd-5c23-4c1f-90ed-2cf88f8f5d68', '86f1ed74-40bb-430e-8fc9-f90d53162096', 'friedrich nietzsche'),

    -- 10. Fyodor Dostoevsky (canonical seed + OL1394248A, shared work: Crime and Punishment 1866)
    ('c14af2fa-c51b-4bd9-a455-912002479df0', 'dece7398-2598-44d4-9d85-ec77abcbe92a', 'fyodor dostoevsky'),

    -- 11. James Joyce (pg_auth_2814 + pg_auth_4217, 1882-1941)
    ('4e905076-62aa-4425-8e94-2571bce096a7', '0f3603cc-b129-4d12-b393-59df693ef157', 'james joyce'),

    -- 12. Jane Austen (canonical seed + pg_auth_1342 + pg_auth_161, 1775-1817)
    ('e0e38e64-d267-4b4b-adff-9620b6104769', '7925dbbe-9fe9-480f-a179-31290b304f85', 'jane austen'),
    ('9b83b48e-ff97-4529-a627-2ca859b2b163', '7925dbbe-9fe9-480f-a179-31290b304f85', 'jane austen'),

    -- 13. Leo Tolstoy (pg_auth_2600 + pg_auth_1399, 1828-1910)
    ('d58a13d0-bd11-4bd2-8625-5eb1613b26ca', '68bc9a26-c52e-4a66-b280-a82b7b3ce6c1', 'leo tolstoy'),

    -- 14. Mary Shelley (canonical seed + OL102749A, The Last Man 1826 / Frankenstein 1818)
    ('60e3e7e3-d576-4fe8-ab7b-656c280e58c7', '4efc20e6-6a5f-4855-bb8a-85025f6cae8e', 'mary shelley'),

    -- 15. Oscar Wilde (canonical seed + pg_auth_174 + pg_auth_844, 1854-1900)
    ('845fa4bb-c29f-4fae-8421-ee216201444e', '91e2def2-5c1a-4eb2-84b3-ddb3a7bee492', 'oscar wilde'),
    ('9193e675-df5c-4c82-849e-fa70a29286cf', '91e2def2-5c1a-4eb2-84b3-ddb3a7bee492', 'oscar wilde'),

    -- 16. Plato (pg_auth_1497 + pg_auth_1656, -428 to -348)
    ('4802a21f-3606-4fe9-8c16-a97112e1ef87', '1e770efe-90f2-4578-8de5-7f41b245f0ef', 'plato'),

    -- 17. Rainer Maria Rilke (canonical seed + OL673325A + gutenberg_author_rilke-rainer-maria;
    --     birth/death NULL on all 3 rows, verified via authored works)
    ('48689c8c-a806-45ac-a17d-d5d7856998b7', '801a1407-2829-4723-9f55-ec6d41006ae6', 'rainer maria rilke'),
    ('d46322c1-bcd3-467c-b9f8-f0794e2e6cd9', '801a1407-2829-4723-9f55-ec6d41006ae6', 'rainer maria rilke'),

    -- 18. Virginia Woolf (canonical seed + OL21594A, shared work: To the Lighthouse 1927)
    ('4fa586ca-4dde-4a26-9e3b-9cb22fbdd69b', '306871cb-3bda-4e8c-9dec-7e1635a1723c', 'virginia woolf'),

    -- 19. Walt Whitman (canonical seed + pg_auth_1322, shared work: Leaves of Grass 1855)
    ('e027fffc-ef3b-4859-ba6d-bd50585e24d6', 'fb369b5b-db32-4882-972d-f0b908537864', 'walt whitman'),

    -- 20. William Shakespeare (pg_auth_1041 + 5 pg_auth_* duplicates, 1564-1616)
    ('fcc977b6-5b22-4b49-bcec-89c0b165c91c', '49ce22e8-c91d-45f1-a26f-3d3e9f68a2de', 'william shakespeare'),
    ('8d136b65-423c-4ddd-8ec9-2883889b6d0e', '49ce22e8-c91d-45f1-a26f-3d3e9f68a2de', 'william shakespeare'),
    ('cc6a79ee-84f8-491b-9abc-fef49d9754e6', '49ce22e8-c91d-45f1-a26f-3d3e9f68a2de', 'william shakespeare'),
    ('3f765794-107e-4f9a-ba62-3312e5bb7d4b', '49ce22e8-c91d-45f1-a26f-3d3e9f68a2de', 'william shakespeare'),
    ('d0863049-bf3d-4b06-82af-9fde46e53e4f', '49ce22e8-c91d-45f1-a26f-3d3e9f68a2de', 'william shakespeare');

DO $$
DECLARE
    v_rec RECORD;
BEGIN
    -- Guard: fail fast if the mapping itself contains any cycle/chain
    IF EXISTS (
        SELECT 1
        FROM _author_merge_map m1
        JOIN _author_merge_map m2 ON m1.canonical_id = m2.dup_id
    ) THEN
        RAISE EXCEPTION 'Invalid merge map: a canonical_id is also listed as a dup_id';
    END IF;

    FOR v_rec IN
        SELECT
            m.dup_id,
            m.canonical_id,
            dup.slug          AS dup_slug,
            dup.display_name  AS dup_display_name,
            dup.birth_year    AS dup_birth_year,
            dup.death_year    AS dup_death_year,
            dup.nationality   AS dup_nationality,
            dup.biography     AS dup_biography,
            dup.portrait_url  AS dup_portrait_url,
            can.display_name  AS can_display_name,
            can.slug          AS can_slug
        FROM _author_merge_map m
        JOIN public.authors dup ON dup.id = m.dup_id
        JOIN public.authors can ON can.id = m.canonical_id
        ORDER BY m.canonical_id, dup.slug, m.dup_id
    LOOP
        -- 1. Backfill missing metadata onto canonical author before deleting duplicate
        UPDATE public.authors can
        SET
            birth_year   = COALESCE(can.birth_year, v_rec.dup_birth_year),
            death_year   = COALESCE(can.death_year, v_rec.dup_death_year),
            nationality  = COALESCE(can.nationality, v_rec.dup_nationality),
            biography    = COALESCE(can.biography, v_rec.dup_biography),
            portrait_url = COALESCE(can.portrait_url, v_rec.dup_portrait_url),
            provenance   = COALESCE(can.provenance, '{}'::jsonb) || jsonb_build_object(
                'merged_author_ids',
                COALESCE(can.provenance->'merged_author_ids', '[]'::jsonb) || to_jsonb(v_rec.dup_id::text),
                'merged_slugs',
                COALESCE(can.provenance->'merged_slugs', '[]'::jsonb) || to_jsonb(v_rec.dup_slug)
            ),
            updated_at   = now()
        WHERE can.id = v_rec.canonical_id;

        -- 2. Transfer existing author_aliases from duplicate to canonical
        INSERT INTO public.author_aliases (
            author_id,
            alias_name,
            alias_type
        )
        SELECT
            v_rec.canonical_id,
            aa.alias_name,
            aa.alias_type
        FROM public.author_aliases aa
        WHERE aa.author_id = v_rec.dup_id
        ON CONFLICT (author_id, alias_name) DO NOTHING;

        DELETE FROM public.author_aliases
        WHERE author_id = v_rec.dup_id;

        -- 3. Preserve duplicate's slug (and display_name if distinct) in author_aliases
        IF v_rec.dup_slug IS NOT NULL AND v_rec.dup_slug <> v_rec.can_slug THEN
            INSERT INTO public.author_aliases (
                author_id,
                alias_name,
                alias_type
            )
            VALUES (
                v_rec.canonical_id,
                v_rec.dup_slug,
                'variant'
            )
            ON CONFLICT (author_id, alias_name) DO NOTHING;
        END IF;

        IF v_rec.dup_display_name IS NOT NULL
           AND lower(btrim(v_rec.dup_display_name)) <> lower(btrim(v_rec.can_display_name)) THEN
            INSERT INTO public.author_aliases (
                author_id,
                alias_name,
                alias_type
            )
            VALUES (
                v_rec.canonical_id,
                v_rec.dup_display_name,
                'variant'
            )
            ON CONFLICT (author_id, alias_name) DO NOTHING;
        END IF;

        -- 4. Re-point work_authors safely (PK is (work_id, author_id, role))
        INSERT INTO public.work_authors (
            work_id,
            author_id,
            role,
            display_order
        )
        SELECT
            wa.work_id,
            v_rec.canonical_id,
            wa.role,
            wa.display_order
        FROM public.work_authors wa
        WHERE wa.author_id = v_rec.dup_id
        ON CONFLICT (work_id, author_id, role) DO NOTHING;

        DELETE FROM public.work_authors
        WHERE author_id = v_rec.dup_id;

        -- 5. Re-point edition_contributors safely (UNIQUE is (edition_id, author_id, role))
        INSERT INTO public.edition_contributors (
            edition_id,
            author_id,
            role,
            display_order
        )
        SELECT
            ec.edition_id,
            v_rec.canonical_id,
            ec.role,
            ec.display_order
        FROM public.edition_contributors ec
        WHERE ec.author_id = v_rec.dup_id
        ON CONFLICT (edition_id, author_id, role) DO NOTHING;

        DELETE FROM public.edition_contributors
        WHERE author_id = v_rec.dup_id;

        -- 6. Re-point ALL external_identifiers directly to canonical_id
        --    (uq_provider_external_key (source_id, external_key) remains intact)
        UPDATE public.external_identifiers
        SET author_id = v_rec.canonical_id
        WHERE author_id = v_rec.dup_id;

        -- 7. Re-point quotes
        UPDATE public.quotes
        SET author_id = v_rec.canonical_id
        WHERE author_id = v_rec.dup_id;

        -- 8. Delete the merged duplicate author row
        DELETE FROM public.authors
        WHERE id = v_rec.dup_id;
    END LOOP;
END $$;

COMMIT;
