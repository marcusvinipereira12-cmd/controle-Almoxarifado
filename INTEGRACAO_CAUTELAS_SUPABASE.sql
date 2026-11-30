-- ALMOXARIFADO CERIMONIAL DRPC-RO
-- Integracao transacional de cautelas e devolucoes.
-- Execute este arquivo no SQL Editor do Supabase conectado ao projeto do Almoxarifado.
-- As funcoes gravam cabecalho, itens, estoque, movimentacoes e historico na mesma transacao.
-- Nenhuma tabela de outros sistemas e alterada.

BEGIN;

-- 1) Registrar uma cautela e baixar o estoque de forma atomica.
CREATE OR REPLACE FUNCTION public.almox_registrar_cautela(
    p_numero text,
    p_evento text,
    p_pessoa text,
    p_data_saida date,
    p_data_prevista date,
    p_responsavel text,
    p_observacoes text,
    p_itens jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_user_id uuid := auth.uid();
    v_cautela_id uuid;
    v_item record;
    v_saldo integer;
    v_quantidade integer;
    v_nome_material text;
    v_tombamento text;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Sessao nao autenticada.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.almox_usuarios
        WHERE user_id = v_user_id AND ativo = TRUE
    ) THEN
        RAISE EXCEPTION 'Usuario nao autorizado ou inativo no Almoxarifado.';
    END IF;

    IF COALESCE(trim(p_numero), '') = '' THEN
        RAISE EXCEPTION 'Informe o numero da cautela.';
    END IF;
    IF COALESCE(trim(p_evento), '') = '' OR COALESCE(trim(p_pessoa), '') = '' THEN
        RAISE EXCEPTION 'Informe o evento/finalidade e quem retirou o material.';
    END IF;
    IF p_data_saida IS NULL THEN
        RAISE EXCEPTION 'Informe a data de saida.';
    END IF;
    IF p_data_prevista IS NOT NULL AND p_data_prevista < p_data_saida THEN
        RAISE EXCEPTION 'A previsao de devolucao nao pode ser anterior a data de saida.';
    END IF;
    IF jsonb_typeof(p_itens) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'A lista de materiais da cautela e invalida.';
    END IF;
    IF jsonb_array_length(p_itens) = 0 THEN
        RAISE EXCEPTION 'Inclua ao menos um material na cautela.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_itens) AS x(material_id uuid, quantidade integer)
        WHERE x.material_id IS NULL OR x.quantidade IS NULL OR x.quantidade <= 0
    ) THEN
        RAISE EXCEPTION 'Material ou quantidade invalida na cautela.';
    END IF;

    -- Bloqueia os registros de estoque em ordem consistente para evitar corrida entre retiradas.
    PERFORM m.id
    FROM public.almox_materiais m
    WHERE m.id IN (
        SELECT DISTINCT x.material_id
        FROM jsonb_to_recordset(p_itens) AS x(material_id uuid, quantidade integer)
    )
    ORDER BY m.id
    FOR UPDATE;

    -- Confere se todos os materiais existem, estao ativos e possuem saldo suficiente.
    IF EXISTS (
        SELECT 1
        FROM (
            SELECT x.material_id, SUM(x.quantidade)::integer AS quantidade_total
            FROM jsonb_to_recordset(p_itens) AS x(material_id uuid, quantidade integer)
            GROUP BY x.material_id
        ) x
        LEFT JOIN public.almox_materiais m ON m.id = x.material_id
        WHERE m.id IS NULL OR m.ativo IS NOT TRUE
           OR COALESCE(m.quantidade, 0) < x.quantidade_total
    ) THEN
        RAISE EXCEPTION 'Um ou mais materiais estao inativos, nao existem ou nao possuem saldo suficiente.';
    END IF;

    INSERT INTO public.almox_cautelas (
        numero, evento, pessoa, data_saida, data_prevista,
        responsavel, observacoes, status, created_by
    ) VALUES (
        trim(p_numero), trim(p_evento), trim(p_pessoa), p_data_saida, p_data_prevista,
        NULLIF(trim(COALESCE(p_responsavel, '')), ''),
        NULLIF(trim(COALESCE(p_observacoes, '')), ''),
        'Em aberto', v_user_id
    ) RETURNING id INTO v_cautela_id;

    FOR v_item IN
        SELECT x.material_id, SUM(x.quantidade)::integer AS quantidade_total
        FROM jsonb_to_recordset(p_itens) AS x(material_id uuid, quantidade integer)
        GROUP BY x.material_id
        ORDER BY x.material_id
    LOOP
        SELECT m.nome, m.tombamento, m.quantidade
        INTO v_nome_material, v_tombamento, v_saldo
        FROM public.almox_materiais m
        WHERE m.id = v_item.material_id;

        v_quantidade := v_item.quantidade_total;

        INSERT INTO public.almox_itens_cautela (
            cautela_id, material_id, nome_material, tombamento, quantidade
        ) VALUES (
            v_cautela_id, v_item.material_id, v_nome_material,
            v_tombamento, v_quantidade
        );

        UPDATE public.almox_materiais
        SET quantidade = quantidade - v_quantidade,
            updated_by = v_user_id,
            updated_at = now()
        WHERE id = v_item.material_id;

        INSERT INTO public.almox_movimentacoes (
            material_id, nome_material, tipo, quantidade,
            saldo_anterior, saldo_posterior, origem_id, observacoes, usuario_id
        ) VALUES (
            v_item.material_id, v_nome_material, 'Saída', v_quantidade,
            v_saldo, v_saldo - v_quantidade, v_cautela_id,
            'Cautela ' || trim(p_numero) || ' - ' || trim(p_evento), v_user_id
        );
    END LOOP;

    INSERT INTO public.almox_historico (
        usuario_id, acao, entidade, entidade_id, detalhes
    ) VALUES (
        v_user_id, 'Cautela registrada', 'cautela', v_cautela_id,
        jsonb_build_object(
            'numero', trim(p_numero), 'evento', trim(p_evento),
            'pessoa', trim(p_pessoa), 'itens', p_itens
        )
    );

    RETURN v_cautela_id;
END;
$function$;

-- 2) Registrar devolucao parcial ou total, repondo somente as quantidades recebidas.
-- Por coerencia com a politica RLS existente (UPDATE de cautelas apenas para administrador),
-- a confirmacao da devolucao fica restrita ao perfil administrador.
CREATE OR REPLACE FUNCTION public.almox_registrar_devolucao(
    p_cautela_id uuid,
    p_data_devolucao date,
    p_devolvido_por text,
    p_observacoes text,
    p_itens jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_user_id uuid := auth.uid();
    v_numero text;
    v_status text;
    v_devolucao_id uuid;
    v_item record;
    v_saldo integer;
    v_item_count integer;
    v_encontrados integer;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Sessao nao autenticada.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.almox_usuarios
        WHERE user_id = v_user_id AND ativo = TRUE AND perfil = 'administrador'
    ) THEN
        RAISE EXCEPTION 'Somente um administrador ativo pode confirmar devolucoes.';
    END IF;

    IF p_cautela_id IS NULL OR p_data_devolucao IS NULL THEN
        RAISE EXCEPTION 'Informe a cautela e a data da devolucao.';
    END IF;
    IF jsonb_typeof(p_itens) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'A lista de itens da devolucao e invalida.';
    END IF;
    IF jsonb_array_length(p_itens) = 0 THEN
        RAISE EXCEPTION 'Informe ao menos um item e a quantidade devolvida.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_itens) AS x(
            item_cautela_id uuid, quantidade integer, condicao text, observacoes text
        )
        WHERE x.item_cautela_id IS NULL OR x.quantidade IS NULL OR x.quantidade <= 0
           OR COALESCE(x.condicao, 'Bom') NOT IN ('Bom', 'Com avaria', 'Em manutenção')
    ) THEN
        RAISE EXCEPTION 'Item, quantidade ou condicao invalida na devolucao.';
    END IF;

    SELECT count(*) INTO v_item_count
    FROM jsonb_to_recordset(p_itens) AS x(
        item_cautela_id uuid, quantidade integer, condicao text, observacoes text
    );

    SELECT c.numero, c.status
    INTO v_numero, v_status
    FROM public.almox_cautelas c
    WHERE c.id = p_cautela_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Cautela nao encontrada.';
    END IF;
    IF v_status = 'Devolvida' THEN
        RAISE EXCEPTION 'Esta cautela ja foi totalmente devolvida.';
    END IF;

    -- Evita repetir a mesma linha de cautela dentro de uma unica devolucao.
    IF v_item_count <> (
        SELECT count(DISTINCT x.item_cautela_id)
        FROM jsonb_to_recordset(p_itens) AS x(
            item_cautela_id uuid, quantidade integer, condicao text, observacoes text
        )
    ) THEN
        RAISE EXCEPTION 'O mesmo item foi informado mais de uma vez.';
    END IF;

    -- Bloqueia as linhas da cautela e os materiais em ordem consistente.
    PERFORM ic.id
    FROM public.almox_itens_cautela ic
    WHERE ic.cautela_id = p_cautela_id
      AND ic.id IN (
        SELECT x.item_cautela_id
        FROM jsonb_to_recordset(p_itens) AS x(
            item_cautela_id uuid, quantidade integer, condicao text, observacoes text
        )
      )
    ORDER BY ic.id
    FOR UPDATE;

    SELECT count(*) INTO v_encontrados
    FROM public.almox_itens_cautela ic
    WHERE ic.cautela_id = p_cautela_id
      AND ic.id IN (
        SELECT x.item_cautela_id
        FROM jsonb_to_recordset(p_itens) AS x(
            item_cautela_id uuid, quantidade integer, condicao text, observacoes text
        )
      );

    IF v_encontrados <> v_item_count THEN
        RAISE EXCEPTION 'Um ou mais itens nao pertencem a esta cautela.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.almox_itens_cautela ic
        WHERE ic.cautela_id = p_cautela_id
          AND ic.id IN (
            SELECT x.item_cautela_id
            FROM jsonb_to_recordset(p_itens) AS x(
                item_cautela_id uuid, quantidade integer, condicao text, observacoes text
            )
          )
          AND ic.material_id IS NULL
    ) THEN
        RAISE EXCEPTION 'Um material desta cautela nao possui mais vinculo ao inventario. Procure o administrador antes de concluir a devolucao.';
    END IF;

    PERFORM m.id
    FROM public.almox_materiais m
    WHERE m.id IN (
        SELECT ic.material_id
        FROM public.almox_itens_cautela ic
        WHERE ic.cautela_id = p_cautela_id
          AND ic.id IN (
            SELECT x.item_cautela_id
            FROM jsonb_to_recordset(p_itens) AS x(
                item_cautela_id uuid, quantidade integer, condicao text, observacoes text
            )
          )
    )
    ORDER BY m.id
    FOR UPDATE;

    -- Confere o saldo ainda pendente de cada item antes de gravar a devolucao.
    FOR v_item IN
        SELECT
            x.item_cautela_id, x.quantidade AS quantidade_devolvida,
            COALESCE(x.condicao, 'Bom') AS condicao,
            x.observacoes AS observacoes_item,
            ic.material_id, ic.nome_material, ic.quantidade AS quantidade_cautelada,
            COALESCE((
                SELECT SUM(idv.quantidade)
                FROM public.almox_itens_devolucao idv
                JOIN public.almox_devolucoes d ON d.id = idv.devolucao_id
                WHERE idv.item_cautela_id = ic.id
            ), 0)::integer AS quantidade_ja_devolvida
        FROM jsonb_to_recordset(p_itens) AS x(
            item_cautela_id uuid, quantidade integer, condicao text, observacoes text
        )
        JOIN public.almox_itens_cautela ic
          ON ic.id = x.item_cautela_id AND ic.cautela_id = p_cautela_id
        ORDER BY ic.material_id, ic.id
    LOOP
        IF v_item.quantidade_devolvida >
           (v_item.quantidade_cautelada - v_item.quantidade_ja_devolvida) THEN
            RAISE EXCEPTION 'A quantidade devolvida de % ultrapassa o saldo pendente.', v_item.nome_material;
        END IF;
    END LOOP;

    INSERT INTO public.almox_devolucoes (
        cautela_id, data_devolucao, devolvido_por, observacoes, registrado_por
    ) VALUES (
        p_cautela_id, p_data_devolucao,
        NULLIF(trim(COALESCE(p_devolvido_por, '')), ''),
        NULLIF(trim(COALESCE(p_observacoes, '')), ''), v_user_id
    ) RETURNING id INTO v_devolucao_id;

    FOR v_item IN
        SELECT
            x.item_cautela_id, x.quantidade AS quantidade_devolvida,
            COALESCE(x.condicao, 'Bom') AS condicao,
            x.observacoes AS observacoes_item,
            ic.material_id, ic.nome_material
        FROM jsonb_to_recordset(p_itens) AS x(
            item_cautela_id uuid, quantidade integer, condicao text, observacoes text
        )
        JOIN public.almox_itens_cautela ic
          ON ic.id = x.item_cautela_id AND ic.cautela_id = p_cautela_id
        ORDER BY ic.material_id, ic.id
    LOOP
        SELECT m.quantidade INTO v_saldo
        FROM public.almox_materiais m
        WHERE m.id = v_item.material_id;

        INSERT INTO public.almox_itens_devolucao (
            devolucao_id, item_cautela_id, quantidade, condicao, observacoes
        ) VALUES (
            v_devolucao_id, v_item.item_cautela_id, v_item.quantidade_devolvida,
            v_item.condicao, NULLIF(trim(COALESCE(v_item.observacoes_item, '')), '')
        );

        UPDATE public.almox_materiais
        SET quantidade = quantidade + v_item.quantidade_devolvida,
            updated_by = v_user_id,
            updated_at = now()
        WHERE id = v_item.material_id;

        INSERT INTO public.almox_movimentacoes (
            material_id, nome_material, tipo, quantidade,
            saldo_anterior, saldo_posterior, origem_id, observacoes, usuario_id
        ) VALUES (
            v_item.material_id, v_item.nome_material, 'Devolução',
            v_item.quantidade_devolvida, v_saldo,
            v_saldo + v_item.quantidade_devolvida, v_devolucao_id,
            'Devolução da cautela ' || v_numero || ' - condicao: ' || v_item.condicao,
            v_user_id
        );
    END LOOP;

    -- O status reflete se ainda existe quantidade pendente em qualquer item.
    UPDATE public.almox_cautelas c
    SET status = CASE WHEN EXISTS (
        SELECT 1
        FROM public.almox_itens_cautela ic
        WHERE ic.cautela_id = p_cautela_id
          AND ic.quantidade > COALESCE((
              SELECT SUM(idv.quantidade)
              FROM public.almox_itens_devolucao idv
              JOIN public.almox_devolucoes d ON d.id = idv.devolucao_id
              WHERE idv.item_cautela_id = ic.id
          ), 0)
    ) THEN 'Parcialmente devolvida' ELSE 'Devolvida' END
    WHERE c.id = p_cautela_id;

    INSERT INTO public.almox_historico (
        usuario_id, acao, entidade, entidade_id, detalhes
    ) VALUES (
        v_user_id, 'Devolução registrada', 'devolucao', v_devolucao_id,
        jsonb_build_object(
            'cautela_id', p_cautela_id,
            'numero_cautela', v_numero,
            'data_devolucao', p_data_devolucao,
            'devolvido_por', p_devolvido_por,
            'itens', p_itens
        )
    );

    RETURN v_devolucao_id;
END;
$function$;


-- 3) Fecha as gravacoes diretas que poderiam contornar a transacao.
-- As consultas continuam permitidas pelas politicas SELECT existentes.
-- As RPCs SECURITY DEFINER acima ficam como caminho autorizado de escrita.
DROP POLICY IF EXISTS almox_cautelas_registrar ON public.almox_cautelas;
DROP POLICY IF EXISTS almox_cautelas_admin ON public.almox_cautelas;
DROP POLICY IF EXISTS almox_itens_cautela_registrar ON public.almox_itens_cautela;
DROP POLICY IF EXISTS almox_devolucoes_registrar ON public.almox_devolucoes;
DROP POLICY IF EXISTS almox_itens_devolucao_registrar ON public.almox_itens_devolucao;
DROP POLICY IF EXISTS almox_movimentacoes_admin ON public.almox_movimentacoes;

-- 4) Somente sessoes autenticadas podem chamar as rotinas.
REVOKE ALL ON FUNCTION public.almox_registrar_cautela(text, text, text, date, date, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.almox_registrar_devolucao(uuid, date, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.almox_registrar_cautela(text, text, text, date, date, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.almox_registrar_devolucao(uuid, date, text, text, jsonb) TO authenticated;

COMMIT;

-- Conferencia das rotinas criadas. Deve retornar duas funcoes.
SELECT p.proname, p.prosecdef AS security_definer
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('almox_registrar_cautela', 'almox_registrar_devolucao')
ORDER BY p.proname;
