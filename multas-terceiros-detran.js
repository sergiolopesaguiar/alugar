// Multas – Carros de Terceiros: botão "Consultar DETRAN" (clone de
// multas-detran.js para a frota de terceiros, pedido do Sérgio, 2026-12-18).
//
// Para o veículo filtrado (ou, sem placa filtrada, para todos os veículos de
// terceiros ATIVOS, uma placa depois da outra na mesma aba), consulta o
// Dossiê do Veículo no portal do DETRAN/SC, compara com as multas_terceiros
// do sistema (pelo número do auto) e:
//  1. copia a linha digitável dos boletos em aberto para o ícone Código de
//     Barras (fica vermelho) - só nas multas que NÃO estão PAGO/AGENDADO;
//  2. cadastra as infrações que ainda não existem no sistema (sem duplicar
//     pelo número do auto), com data limite de defesa/indicação;
//  3. baixa o PDF da infração no DETRAN e anexa no clipe (Google Drive);
//  4. abre o e-mail já existente (envelope) para cada infração nova, com o
//     requerimento certo (órgão 300 = DNIT -> Requerimento DNIT e assunto
//     "Preencher e assinar pelo GOV"). O envio continua sendo confirmado
//     pelo usuário no botão ENVIAR E-MAIL; a Data Email só é gravada depois
//     da confirmação do Gmail (função já existente);
//  5. mostra um resumo no final.
// Nunca paga nada e nunca mexe em multa PAGO/AGENDADO.
//
// COMO FALA COM O DETRAN
// O site é estático e o portal do DETRAN exige login gov.br, então a leitura
// do dossiê acontece no próprio Chrome do usuário: o botão abre a janela do
// DETRAN e o script "Alugar - Ponte DETRAN" (Tampermonkey, arquivo
// detran-ponte.user.js) que roda nessa janela faz a consulta, lê os dados e os
// PDFs e devolve para esta página por postMessage. Login, CAPTCHA ou
// confirmação de segurança: o usuário resolve na janela do DETRAN.

const DETRAN_ORIGEM = 'https://servicos.detran.sc.gov.br';
const DETRAN_URL_CONSULTA = DETRAN_ORIGEM + '/consulta-dossie-veiculo';
const DETRAN_CANAL = 'alugar-detran';
const DETRAN_URL_SCRIPT = 'https://sergiolopesaguiar.github.io/alugar/detran-ponte.user.js';
// Favorito alternativo (sem extensão): carrega o mesmo script na aba do DETRAN.
const DETRAN_FAVORITO = "javascript:(function(){var s=document.createElement('script');s.src='" + DETRAN_URL_SCRIPT + "?t='+Date.now();document.body.appendChild(s);})();";
const DETRAN_ORGAO_DNIT = 300;
const DETRAN_SUFIXO_ASSUNTO_DNIT = 'Preencher e assinar pelo GOV';

// Sem restrição de placa nesta aba - todos os veículos de terceiros ativos
// com Renavam entram na consulta "todos".
const DETRAN_PLACAS_LIBERADAS = null;

// Pausa a cada N placas numa consulta da frota (geral = true), pra reduzir a
// chance do DETRAN limitar/bloquear consultas seguidas demais - pedido do
// Sérgio 2026-12-18, depois de uma consulta real esbarrar nisso (9 placas
// seguidas com "o DETRAN não respondeu em 2 minutos" depois de só ~38
// consultas bem-sucedidas). Não é uma garantia (não há como saber o limite
// real do portal), só reduz o ritmo de pedidos seguidos.
const DETRAN_TAMANHO_LOTE = 25;
const DETRAN_PAUSA_ENTRE_LOTES_MS = 45000;

// Chaves em localStorage PRÓPRIAS desta aba (prefixo "Terceiros"), para nunca
// se misturar com o progresso/relatório da consulta DETRAN da frota própria
// (multas-detran.js, chaves alugarDetranProgresso/alugarDetranUltima*).
const DETRAN_PROGRESSO_CHAVE = 'alugarDetranTerceirosProgresso';

// Chave à parte para o "Último relatório" (ícone fora do modal, ao lado de
// "Consultar DETRAN"). Guarda um resumo da ÚLTIMA consulta concluída (frota
// de terceiros ou placa única) com os mesmos números e infrações novas do
// relatório em PDF, mas sobrevive mesmo depois que o progresso já foi limpo
// (consulta concluída com sucesso) ou numa consulta de placa única (que nunca
// usa o progresso). Só é substituída pela consulta seguinte - nunca apagada sozinha.
const DETRAN_ULTIMO_RELATORIO_CHAVE = 'alugarDetranTerceirosUltimoRelatorio';

// ====================================================================== funções puras
// (sem DOM/rede - testadas isoladamente)

// "55324758N " -> "55324758N"; "1V 1971215" -> "1V1971215" (só para comparar).
function detranNormAuto(n){
    return String(n || '').replace(/\s+/g, '').toUpperCase();
}

// Linha digitável -> só dígitos (mesma regra do ícone Código de Barras).
function detranDigitos(linha){
    return String(linha || '').replace(/\D/g, '');
}

// Órgão autuador: 1º pedaço do protocolo ("300.7455.S045789031" -> 300);
// sem protocolo, tenta o débito ("UF:RD-000300-S045789031-7455").
function detranOrgaoDaInfracao(inf, debito){
    const p = String(inf?.protocolo || '').split('.')[0].trim();
    if(/^\d+$/.test(p)) return Number(p);
    const m = String(debito?.descricaoClasse || '').match(/RD-(\d+)-/);
    return m ? Number(m[1]) : null;
}

// Código da infração (ex.: 7455): 2º pedaço do protocolo.
function detranCodigoInfracao(inf){
    const p = String(inf?.protocolo || '').split('.');
    return p.length >= 3 && /^\d+$/.test(p[1].trim()) ? p[1].trim() : null;
}

// Regra do Sérgio (2026-12-14): multa por NÃO IDENTIFICAÇÃO DO INFRATOR
// (NIC) é cadastrada normalmente (código de barras, PDF...), mas NÃO recebe
// o e-mail com a infração e o requerimento - não há condutor a indicar.
// O DETRAN abrevia ("MULTA POR NÃO IDENTIF.DO INFRATOR"), por isso compara o início.
function detranEhNaoIdentificacao(descricao){
    const t = String(descricao || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ');
    return /MULTA POR NAO IDENTIF/.test(t);
}

function detranEhDnit(orgao){
    return Number(orgao) === DETRAN_ORGAO_DNIT;
}

// Débito (boleto) de uma infração: o descricaoClasse traz o número do auto.
function detranDebitoDoAuto(debitos, numeroAuto){
    const alvo = detranNormAuto(numeroAuto);
    if(!alvo) return null;
    return (debitos || []).find(d => {
        const desc = detranNormAuto(d.descricaoClasse);
        return desc.includes('-' + alvo + '-') || desc.endsWith('-' + alvo) || desc.includes(alvo);
    }) || null;
}

// PAGO / AGENDADO / pendente a partir do texto livre "Registro Pg Detran"
// (mesma regra do ícone Código de Barras, repetida aqui para os testes).
function detranSituacaoPg(texto){
    if(typeof situacaoPagamentoDetran === 'function') return situacaoPagamentoDetran(texto);
    const t = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
    if(/NAO\s+PAGO/.test(t)) return 'pendente';
    if(t.includes('PAGO')) return 'pago';
    if(t.includes('AGENDAD')) return 'agendado';
    return 'pendente';
}

// Classifica o texto de erro de uma placa em um dos status individuais
// pedidos pelo Sérgio (2026-12-18): 'outra_uf' (DETRAN/SC confirmou que a
// placa não é registrada em SC - via o prefixo que a Ponte DETRAN manda,
// ver textoNaoEncontradoSC em detran-ponte.user.js), 'limite' (sintoma de
// limitação de consultas do portal - o watchdog de 2 minutos sem resposta),
// ou 'erro' (qualquer outro problema: CAPTCHA, instabilidade, veículo
// protegido, placa divergente etc.) - sempre retentável, diferente de
// 'outra_uf'.
function detranClassificarErro(texto){
    const t = String(texto || '');
    if(/^N[ÃA]O REGISTRADO EM SC/i.test(t)) return 'outra_uf';
    if(/n[ãa]o respondeu em \d+ minutos?/i.test(t)) return 'limite';
    return 'erro';
}

// Um veículo conta como "concluído" (não entra mais na fila de retentativa)
// quando foi consultado sem erro OU quando o DETRAN confirmou que não é
// registrado em SC ('outra_uf') - pedido do Sérgio 2026-12-18: nunca tentar
// de novo essa mesma placa no DETRAN-SC.
function detranVeiculoConcluido(v){
    if(!v) return false;
    if(!v.erro) return true;
    if(v.tipoErro === 'outra_uf') return true;
    // Progresso salvo antes de 2026-12-18 (v1.6.0 da ponte/v3 deste arquivo)
    // já guardava esse texto, mas sem o campo tipoErro - reconhece pelo texto
    // pra não tratar como pendente algo que já era "outra UF".
    return /^N[ÃA]O REGISTRADO EM SC/i.test(String(v.erro));
}

// Compara o dossiê com o sistema e diz o que fazer, sem gravar nada.
//   veiculoId: id do veículo consultado
//   multas:    TODAS as multas do sistema [{id, veiculo_id, numero_auto, registro_pg_detran, codigo_barras}]
//   dados:     {infracoes, debitos} vindos do DETRAN
function detranPlanejar(veiculoId, multas, dados){

    const porAuto = new Map();
    (multas || []).forEach(m => {
        const k = detranNormAuto(m.numero_auto);
        if(k && !porAuto.has(k)) porAuto.set(k, m);
    });

    const plano = {
        infracoes: [],          // todas as infrações em aberto no DETRAN (sem repetir)
        novas: [],              // {inf, debito, orgao}
        ignoradas: [],          // infrações fora do sistema que não estão "Em aberto" (canceladas, advertidas...)
        codigos: [],            // {multa, codigo, anterior, debito}
        jaComCodigo: [],        // {multa, debito}
        pagasOuAgendadas: [],   // {multa, debito, situacao}
        semBoleto: [],          // {multa|inf, debito} débito sem linha digitável
        outroVeiculo: [],       // {multa, inf} auto cadastrado em outro veículo
        debitosSemMulta: [],    // débitos que não são de nenhuma infração (IPVA, licenciamento...)
        paraVerificarPdfAuto: []// {multa, inf} infrações já cadastradas (não pagas/agendadas) encontradas
                                // de novo no DETRAN - candidatas a rebaixar o PDF da infração se ainda
                                // não tiver o anexo tipo "auto" (ver detranMultaTemPdfAutoAnexado).
                                // Pedido do Sérgio 2026-12-18, depois de uma consulta ser interrompida
                                // (limite de consultas do DETRAN) antes do passo de anexar: os PDFs já
                                // baixados na memória da aba se perderam e a infração ficou sem anexo,
                                // sem nenhuma forma de tentar de novo numa consulta futura da mesma placa.
    };

    const vistos = new Set();
    (dados.infracoes || []).forEach(inf => {
        const k = detranNormAuto(inf.numeroAuto);
        if(!k || vistos.has(k)) return;
        vistos.add(k);
        plano.infracoes.push(inf);
    });

    const debitosUsados = new Set();

    plano.infracoes.forEach(inf => {
        const k = detranNormAuto(inf.numeroAuto);
        const debito = detranDebitoDoAuto(dados.debitos, inf.numeroAuto);
        if(debito) debitosUsados.add(debito);
        const multa = porAuto.get(k);

        if(!multa){
            // Só cadastra infração "Em aberto". As do histórico canceladas,
            // advertidas, justificadas, de outra jurisdição ou pagas ficam de fora.
            if(inf.status && !/aberto/i.test(String(inf.status))){
                plano.ignoradas.push(inf);
                return;
            }
            plano.novas.push({inf, debito, orgao: detranOrgaoDaInfracao(inf, debito)});
            return;
        }
        if(Number(multa.veiculo_id) !== Number(veiculoId)){
            plano.outroVeiculo.push({multa, inf});
            return;
        }
        // Candidata a rebaixar o PDF (independe de ter débito/boleto - conta
        // só a infração em si), desde que não esteja paga/agendada.
        if(!['pago', 'agendado'].includes(detranSituacaoPg(multa.registro_pg_detran))){
            plano.paraVerificarPdfAuto.push({multa, inf});
        }
        if(!debito) return;
        const situacao = detranSituacaoPg(multa.registro_pg_detran);
        if(situacao === 'pago' || situacao === 'agendado'){
            plano.pagasOuAgendadas.push({multa, debito, situacao});
            return;
        }
        const codigo = detranDigitos(debito.linhaDigitavel);
        if(!codigo){
            plano.semBoleto.push({multa, debito});
            return;
        }
        if(detranDigitos(multa.codigo_barras) === codigo){
            plano.jaComCodigo.push({multa, debito});
            return;
        }
        plano.codigos.push({multa, codigo, anterior: multa.codigo_barras || null, debito});
    });

    // Débitos de multas já cadastradas que não aparecem em "infrações em aberto".
    (dados.debitos || []).forEach(d => {
        if(debitosUsados.has(d)) return;
        const multa = [...porAuto.entries()].find(([k]) => detranNormAuto(d.descricaoClasse).includes(k))?.[1];
        if(!multa || Number(multa.veiculo_id) !== Number(veiculoId)){
            plano.debitosSemMulta.push(d);
            return;
        }
        debitosUsados.add(d);
        const situacao = detranSituacaoPg(multa.registro_pg_detran);
        if(situacao === 'pago' || situacao === 'agendado'){ plano.pagasOuAgendadas.push({multa, debito: d, situacao}); return; }
        const codigo = detranDigitos(d.linhaDigitavel);
        if(!codigo){ plano.semBoleto.push({multa, debito: d}); return; }
        if(detranDigitos(multa.codigo_barras) === codigo){ plano.jaComCodigo.push({multa, debito: d}); return; }
        plano.codigos.push({multa, codigo, anterior: multa.codigo_barras || null, debito: d});
    });

    return plano;
}

// Linha da tabela multas para uma infração nova.
function detranRegistroNovaMulta(veiculoId, nova, hojeIso){
    const inf = nova.inf;
    const dh = String(inf.dataHoraAutuacao || '');
    const local = String(inf.localInfracao || '').replace(/\s+/g, ' ').trim();
    const mun = local.match(/-\s*([^-]+)\/([A-Z]{2})\s*$/);
    const limite = inf.dataLimiteDefesa ? String(inf.dataLimiteDefesa).slice(0, 10) : null;
    const codigo = detranDigitos(nova.debito?.linhaDigitavel);
    const obs = [
        inf.descricao ? String(inf.descricao).trim() : '',
        inf.situacao ? String(inf.situacao).trim() : '',
        local ? 'Local: ' + local : '',
        limite ? `Limite defesa/indicação (DETRAN): ${limite.split('-').reverse().join('/')}` : '',
        `Cadastrada pela consulta DETRAN em ${String(hojeIso).split('-').reverse().join('/')}`
    ].filter(Boolean).join(' | ');
    return {
        veiculo_id: Number(veiculoId),
        numero_auto: String(inf.numeroAuto || '').trim(),
        orgao_autuador: nova.orgao != null ? String(nova.orgao) : null,
        codigo_infracao: detranCodigoInfracao(inf),
        descricao: inf.descricao ? String(inf.descricao).trim() : null,
        data_infracao: /^\d{4}-\d{2}-\d{2}/.test(dh) ? dh.slice(0, 10) : null,
        hora_infracao: /T(\d{2}:\d{2})/.test(dh) ? dh.match(/T(\d{2}:\d{2})/)[1] : null,
        local_infracao: local || null,
        municipio: mun ? mun[1].trim() : null,
        uf: mun ? mun[2] : null,
        valor: inf.valor != null ? Number(inf.valor) : null,
        vencimento: nova.debito?.dataVencimentoOriginal ? String(nova.debito.dataVencimentoOriginal).slice(0, 10) : null,
        status: inf.status ? String(inf.status).trim().slice(0, 30) : null,
        data_consulta: hojeIso,
        data_limite_defesa: limite,
        registro_pg_detran: 'AGUARDANDO',
        codigo_barras: codigo || null,
        observacao: obs
    };
}

// Algumas colunas antigas da tabela multas são varchar curtas. Se o banco
// recusar por tamanho ("value too long for type character varying(N)"),
// corta os campos de texto secundários em N e tenta de novo (o texto
// completo já está na observação). numero_auto, codigo_barras e observacao não são cortados.
function detranCortarRegistro(registro, n){
    const r = Object.assign({}, registro);
    Object.keys(r).forEach(k => {
        if(['numero_auto', 'observacao', 'codigo_barras'].includes(k)) return;
        if(typeof r[k] === 'string' && r[k].length > n) r[k] = r[k].slice(0, n);
    });
    return r;
}

// Assunto do e-mail: acrescenta "Preencher e assinar pelo GOV" quando houver multa DNIT.
function detranAssuntoComDnit(assunto, temDnit){
    if(!temDnit || String(assunto).includes(DETRAN_SUFIXO_ASSUNTO_DNIT)) return assunto;
    return `${assunto} – ${DETRAN_SUFIXO_ASSUNTO_DNIT}`;
}

function detranPlacaLiberada(placa){
    return !DETRAN_PLACAS_LIBERADAS || DETRAN_PLACAS_LIBERADAS.includes(String(placa || '').toUpperCase());
}

// ====================================================================== assunto do e-mail (DNIT)
// Envolve montarAssuntoEmail (multas-email.js): multa com órgão autuador 300
// (DNIT) ganha "Preencher e assinar pelo GOV" no assunto. Só vale para multas
// com orgao_autuador gravado (as cadastradas pela consulta DETRAN).
if(typeof montarAssuntoEmail === 'function' && !montarAssuntoEmail.__detran){
    const original = montarAssuntoEmail;
    const novo = function(itens){
        const temDnit = (itens || []).some(i => {
            const m = typeof multaPorId === 'function' ? multaPorId(Number(i.multa_id)) : null;
            return m && detranEhDnit(m.orgao_autuador);
        });
        return detranAssuntoComDnit(original(itens), temDnit);
    };
    novo.__detran = true;
    montarAssuntoEmail = novo;   // eslint-disable-line no-global-assign
}

// Veículos de terceiros para a consulta "todos": só os com situação ATIVO e
// com Renavam. (Inativos ficam de fora - pedido explícito do Sérgio: "Consulta
// de todos os veículos de terceiros ativos".)
function detranSepararFrota(veiculos){
    const r = {consultar: [], semRenavam: [], vendidos: []};
    (veiculos || []).forEach(v => {
        if(String(v.situacao || 'ativo').toLowerCase() !== 'ativo') r.vendidos.push(v);
        else if(!String(v.renavam || '').replace(/\D/g, '')) r.semRenavam.push(v);
        else r.consultar.push(v);
    });
    r.consultar.sort((a, b) => String(a.placa).localeCompare(String(b.placa)));
    return r;
}

// ====================================================================== estado
let detranExec = null;   // execução em andamento

function detranHoraBr(d){
    return (d || new Date()).toLocaleString('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
}

function detranUltimaConsulta(placa){
    try { return JSON.parse(localStorage.getItem('alugarDetranTerceirosUltima:' + placa) || 'null'); } catch(e){ return null; }
}

// ====================================================================== progresso da consulta da frota (Continuar/Reiniciar)
// Salvo a cada placa concluída (sucesso ou erro), ao clicar em Parar, a cada
// PDF anexado e a cada e-mail confirmado - sobrevive a fechar a aba, atualizar
// a página ou encerrar o navegador (localStorage). O arquivo do PDF (blob) não
// é salvo (não dá para guardar no localStorage); se a consulta for interrompida
// antes do PDF ser anexado, ao retomar isso vira uma pendência de anexar
// manualmente pelo clipe - não há perda de dados (nada é gravado em duplicidade
// nem apagado), só o anexo automático daquele PDF específico não é refeito.
function detranProgressoLer(){
    try { return JSON.parse(localStorage.getItem(DETRAN_PROGRESSO_CHAVE) || 'null'); } catch(e){ return null; }
}

function detranProgressoLimpar(){
    try { localStorage.removeItem(DETRAN_PROGRESSO_CHAVE); } catch(e){}
    detranAtualizarBotoesRetomar();
}

// Todas as placas da frota original já têm resultado sem erro? Então não há
// mais nada para "continuar" (os passos finais de anexo/e-mail que sobrarem
// seguem pelo fluxo normal - clipe/envelope na linha da multa, como em
// qualquer consulta concluída).
function detranProgressoNadaPendente(prog){
    if(!prog || !Array.isArray(prog.fila) || !prog.fila.length) return true;
    const porVeiculo = prog.porVeiculo || {};
    return prog.fila.every(v => detranVeiculoConcluido(porVeiculo[v.placa]));
}

// Devolve o progresso salvo só quando há de fato uma consulta interrompida
// (alguma placa nunca tentada ou com erro/tempo esgotado).
function detranProgressoPendente(){
    const prog = detranProgressoLer();
    return prog && !detranProgressoNadaPendente(prog) ? prog : null;
}

function detranProgressoSalvar(){
    const x = detranExec;
    if(!x || !x.geral) return;
    try {
        const novas = (x.novas || []).map(n => ({
            id: n.id || null, placa: n.placa, numeroAuto: n.numeroAuto, registro: n.registro,
            erro: n.erro || null, anexado: !!n.anexado, emailEnviado: n.emailEnviado || null,
            semEmail: !!n.semEmail,
            pdfErro: n.pdfErro || (n.id && !n.anexado && !n.pdf ? 'PDF ainda não anexado' : null)
        }));
        const boletos = (x.boletos || []).map(b => ({
            multaId: b.multaId, placa: b.placa, numeroAuto: b.numeroAuto, idDebito: b.idDebito, linhaDigitavel: b.linhaDigitavel,
            anexado: !!b.anexado,
            pdfErro: b.pdfErro || (!b.anexado && !b.pdf ? 'boleto ainda não anexado' : null)
        }));
        const pdfsAuto = (x.pdfsAuto || []).map(p => ({
            multaId: p.multaId, placa: p.placa, numeroAuto: p.numeroAuto,
            anexado: !!p.anexado,
            pdfErro: p.pdfErro || (!p.anexado && !p.pdf ? 'PDF da infração já cadastrada ainda não anexado' : null)
        }));
        const dados = {
            versao: 1,
            iniciado: x.iniciadoEm || new Date().toISOString(),
            atualizado: new Date().toISOString(),
            fila: (x.filaOriginal || x.fila).map(v => ({id: v.id, placa: v.placa, renavam: v.renavam})),
            porVeiculo: x.porVeiculo,
            resumo: x.resumo,
            novas,
            boletos,
            pdfsAuto,
            log: (x.log || []).slice(-80)
        };
        localStorage.setItem(DETRAN_PROGRESSO_CHAVE, JSON.stringify(dados));
    } catch(e){}
    detranAtualizarBotoesRetomar();
}

// ====================================================================== botão (ao lado dos requerimentos)
// Com placa filtrada: consulta só ela. Sem placa: consulta toda a frota ativa.
function detranAtualizarBotao(){
    const b = document.getElementById('btnConsultarDetran');
    if(!b) return;
    const placa = document.getElementById('filtroPlaca')?.value || '';
    const veic = (veiculosCache || []).find(v => v.placa === placa);
    const ult = placa ? detranUltimaConsulta(placa) : detranUltimaConsulta('*');
    if(!placa){
        b.disabled = false;
        b.innerHTML = '<i class="bi bi-search"></i> Consultar DETRAN <i class="bi bi-caret-down-fill small"></i>';
        b.title = 'Abre o menu: consultar todos, continuar consulta anterior, selecionar placas manualmente ou consultar por quantidade' + (ult ? ` (última consulta geral: ${detranHoraBr(new Date(ult.em))})` : '');
        return;
    }
    b.innerHTML = '<i class="bi bi-search"></i> Consultar DETRAN';
    if(!detranPlacaLiberada(placa)){
        b.disabled = true;
        b.title = `Consultar DETRAN em fase de teste: liberado só para ${DETRAN_PLACAS_LIBERADAS.join(', ')}`;
    } else if(!veic?.renavam){
        b.disabled = true;
        b.title = 'Este veículo não tem Renavam cadastrado (Cadastros > Veículos) - o DETRAN exige placa + Renavam';
    } else {
        b.disabled = false;
        // Última consulta BEM-SUCEDIDA (banco, sobrevive entre navegadores/
        // computadores) tem prioridade sobre a última tentativa só desta aba.
        const infoBanco = detranVeiculosInfo ? detranVeiculosInfo.get(placa) : null;
        const sucessoEm = infoBanco && infoBanco.consulta_detran_sucesso_em ? new Date(infoBanco.consulta_detran_sucesso_em) : null;
        b.title = 'Consultar multas e boletos desta placa no DETRAN/SC' + (sucessoEm
            ? ` (última consulta com sucesso: ${detranHoraBr(sucessoEm)})`
            : (ult ? ` (última tentativa: ${detranHoraBr(new Date(ult.em))})` : ''));
    }
    detranAtualizarBotoesRetomar();
}

// Botões "Continuar consulta" (verde) e "Reiniciar consulta": ficam ao lado de
// "Consultar DETRAN (todos)", visíveis sempre que existir uma consulta da
// frota interrompida (pedido do Sérgio, 2026-12-17) - mesmo que a página
// tenha sido recarregada ou o navegador reaberto, já que o progresso vem do
// localStorage. Só fazem sentido no escopo "todos" (sem placa filtrada) e
// enquanto não há uma consulta rodando nesta aba agora.
function detranAtualizarBotoesRetomar(){
    const bC = document.getElementById('btnContinuarDetran');
    const bR = document.getElementById('btnReiniciarDetran');
    if(!bC || !bR) return;
    const placa = document.getElementById('filtroPlaca')?.value || '';
    const rodando = !!(detranExec && detranExec.geral && !['fim', 'erro'].includes(detranExec.fase));
    const prog = (!placa && !rodando) ? detranProgressoPendente() : null;
    bC.classList.toggle('d-none', !prog);
    bR.classList.toggle('d-none', !prog);
    if(prog){
        const total = prog.fila.length;
        const feitos = Object.values(prog.porVeiculo || {}).filter(detranVeiculoConcluido).length;
        bC.title = `Retomar a consulta da frota de onde parou (${feitos} de ${total} placa(s) já concluída(s))`;
    }
}

function detranInstalarBotao(){
    if(document.getElementById('btnConsultarDetran')) return;
    const ref = document.getElementById('btnReq_dnit');
    if(!ref) return;
    const b = document.createElement('button');
    b.id = 'btnConsultarDetran';
    b.className = 'btn btn-outline-danger';
    b.disabled = true;
    b.innerHTML = '<i class="bi bi-search"></i> Consultar DETRAN';
    b.onclick = () => detranCliqueConsultar();
    ref.insertAdjacentElement('afterend', b);

    const bContinuar = document.createElement('button');
    bContinuar.id = 'btnContinuarDetran';
    bContinuar.className = 'btn btn-success d-none';
    bContinuar.innerHTML = '<i class="bi bi-play-fill"></i> Continuar consulta';
    bContinuar.onclick = () => detranContinuarConsulta();
    b.insertAdjacentElement('afterend', bContinuar);

    const bReiniciar = document.createElement('button');
    bReiniciar.id = 'btnReiniciarDetran';
    bReiniciar.className = 'btn btn-outline-secondary d-none';
    bReiniciar.innerHTML = '<i class="bi bi-arrow-counterclockwise"></i> Reiniciar consulta';
    bReiniciar.title = 'Descartar o progresso salvo e consultar a frota inteira de novo';
    bReiniciar.onclick = () => detranReiniciarConsulta();
    bContinuar.insertAdjacentElement('afterend', bReiniciar);

    const bUltimoRelatorio = document.createElement('button');
    bUltimoRelatorio.id = 'btnUltimoRelatorioDetran';
    bUltimoRelatorio.className = 'btn btn-outline-primary';
    bUltimoRelatorio.innerHTML = '<i class="bi bi-file-earmark-pdf"></i> Último relatório';
    bUltimoRelatorio.onclick = () => detranVerUltimoRelatorio();
    bReiniciar.insertAdjacentElement('afterend', bUltimoRelatorio);

    detranAtualizarBotao();
    detranAtualizarBotaoUltimoRelatorio();
}

// Situação dos veículos de terceiros (ativo/inativo): a lista da tela
// (veiculosCache) já traz essa coluna (carregarVeiculos em multas-terceiros.js
// já seleciona situacao), mas é relida à parte aqui para não depender da
// ordem de carregamento entre os dois arquivos.
let detranStatusVeiculos = null;   // placa -> situacao
// placa -> {id, placa, renavam, proprietario_nome, uf, situacao,
// consulta_detran_status, consulta_detran_em, consulta_detran_sucesso_em,
// consulta_detran_detalhe} - usado pelo menu "Consultar DETRAN" (seleção
// manual, por quantidade e para mostrar a última consulta bem-sucedida).
let detranVeiculosInfo = null;
async function detranCarregarStatus(){
    try {
        const {data, error} = await supabaseClient.from('veiculos_terceiros')
            .select('id, placa, renavam, proprietario_nome, uf, situacao, consulta_detran_status, consulta_detran_em, consulta_detran_sucesso_em, consulta_detran_detalhe');
        if(!error){
            detranStatusVeiculos = new Map((data || []).map(v => [v.placa, v.situacao || '']));
            detranVeiculosInfo = new Map((data || []).map(v => [v.placa, v]));
        }
    } catch(e){}
}
if(typeof window !== 'undefined' && typeof supabaseClient !== 'undefined') detranCarregarStatus();

// ====================================================================== situação individual da consulta DETRAN (banco)
// Pedido do Sérgio 2026-12-18: cada veículo guarda no banco (colunas
// consulta_detran_status/_em/_detalhe de veiculos_terceiros, não só no
// localStorage desta aba) a situação da última consulta: 'aguardando'
// (nunca tentada ou reiniciada), 'sucesso', 'outra_uf', 'erro' ou 'limite'.
// Isso sobrevive a reiniciar o navegador, internet cair, limite do DETRAN,
// consulta interrompida manualmente ou até trocar de computador - o
// localStorage (alugarDetranTerceirosProgresso) continua existindo em
// paralelo só para dar continuidade fina (log, PDFs/boletos já baixados)
// quando a consulta é retomada na MESMA aba/navegador.
function detranStatusGravar(veiculoId, status, detalhe){
    if(!veiculoId || typeof supabaseClient === 'undefined') return;
    const agora = new Date().toISOString();
    const patch = {
        consulta_detran_status: status,
        consulta_detran_em: agora,
        consulta_detran_detalhe: detalhe ? String(detalhe).slice(0, 500) : null
    };
    // Guardada à parte (coluna própria) porque consulta_detran_em é
    // sobrescrita por QUALQUER tentativa (inclusive erro/limite depois de um
    // sucesso) - pedido do Sérgio 2026-12-18: mostrar a data da última
    // consulta BEM-SUCEDIDA de cada veículo, mesmo que uma tentativa mais
    // recente tenha falhado.
    if(status === 'sucesso') patch.consulta_detran_sucesso_em = agora;
    supabaseClient.from('veiculos_terceiros').update(patch).eq('id', veiculoId).then(() => {}, () => {});
    if(detranVeiculosInfo && detranVeiculosInfo.has(_detranPlacaDoId(veiculoId))){
        Object.assign(detranVeiculosInfo.get(_detranPlacaDoId(veiculoId)), patch);
    }
}

// Pequeno auxiliar: acha a placa a partir do id (para atualizar o cache local
// detranVeiculosInfo sem esperar um novo SELECT).
function _detranPlacaDoId(veiculoId){
    if(!detranVeiculosInfo) return null;
    for(const [placa, info] of detranVeiculosInfo){ if(info && Number(info.id) === Number(veiculoId)) return placa; }
    return null;
}

// Lê do banco a situação atual de cada veículo da fila (fresca - não usa
// cache) e separa em concluídos (sucesso/outra_uf - não entram de novo na
// fila) e pendentes (aguardando/erro/limite - precisam ser (re)consultados).
async function detranStatusResumoDb(fila){
    if(!fila || !fila.length || typeof supabaseClient === 'undefined') return null;
    try {
        const {data, error} = await supabaseClient.from('veiculos_terceiros')
            .select('id, consulta_detran_status, consulta_detran_detalhe')
            .in('id', fila.map(v => v.id));
        if(error) return null;
        const porId = new Map((data || []).map(v => [v.id, v]));
        const concluidos = [], pendentes = [];
        fila.forEach(v => {
            const status = porId.get(v.id)?.consulta_detran_status || 'aguardando';
            (['sucesso', 'outra_uf'].includes(status) ? concluidos : pendentes).push(v);
        });
        return {total: fila.length, concluidos, pendentes, porId};
    } catch(e){ return null; }
}

// "Consultar todos novamente": zera a situação de todo mundo (inclusive
// 'outra_uf' - é o momento certo para reconferir, por exemplo depois de
// corrigir um Renavam cadastrado errado).
async function detranStatusResetarTodos(fila){
    if(!fila || !fila.length || typeof supabaseClient === 'undefined') return;
    try {
        await supabaseClient.from('veiculos_terceiros').update({
            consulta_detran_status: 'aguardando', consulta_detran_em: null, consulta_detran_detalhe: null
        }).in('id', fila.map(v => v.id));
    } catch(e){}
}

// Mesma coisa, mas para todos os veículos ativos com Renavam de uma vez
// (usado por "Reiniciar consulta", que não tem a lista da fila em mãos).
async function detranStatusResetarTodosAtivos(){
    if(typeof supabaseClient === 'undefined') return;
    try {
        await supabaseClient.from('veiculos_terceiros').update({
            consulta_detran_status: 'aguardando', consulta_detran_em: null, consulta_detran_detalhe: null
        }).eq('situacao', 'ativo').not('renavam', 'is', null);
    } catch(e){}
}

if(typeof filtrarPorPlaca === 'function' && !filtrarPorPlaca.__detran){
    const orig = filtrarPorPlaca;
    const novo = function(){ const r = orig.apply(this, arguments); detranAtualizarBotao(); return r; };
    novo.__detran = true;
    filtrarPorPlaca = novo;   // eslint-disable-line no-global-assign
}

if(typeof document !== 'undefined'){
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', detranInstalarBotao);
    else detranInstalarBotao();
}

// ====================================================================== modal / log
function detranModal(){
    const el = garantirModal('modalConsultaDetran', 'modal-xl');
    if(!el.dataset.pronto){
        el.dataset.pronto = '1';
        el.setAttribute('data-bs-backdrop', 'static');
    }
    return el;
}

function detranDesenhar(){
    const x = detranExec;
    if(!x) return;
    const el = detranModal();
    const r = x.resumo;
    // Baseado no total da frota (não só na fila restante): depois de retomar
    // com pouca gente faltando, continua no modo "frota" (Parar/Continuar/
    // Reiniciar, tabela por placa), mesmo que sobre só 1 veículo pendente.
    const lote = !!x.geral && (x.filaOriginal || x.fila).length > 1;
    const linhasLog = x.log.slice(-300).slice().reverse().map(l => `<div class="small ${l.cls || ''}">${meEsc(l.hora)} – ${l.html}</div>`).join('');
    const pend = r.pendencias.map(p => `<li>${p}</li>`).join('');
    const novasHtml = x.novas.map(n => `
        <tr>
            <td>${meEsc(n.placa)}</td>
            <td>${meEsc(n.registro.numero_auto)}${detranEhDnit(n.registro.orgao_autuador) ? ' <span class="badge bg-warning text-dark">DNIT</span>' : ''}</td>
            <td>${meEsc(n.registro.data_infracao ? meFmtData(n.registro.data_infracao) : '')}</td>
            <td class="text-end text-nowrap">R$ ${meFmtValor(n.registro.valor)}</td>
            <td>${n.registro.data_limite_defesa ? meFmtData(n.registro.data_limite_defesa) : '<span class="text-danger">sem data</span>'}</td>
            <td>${n.id ? '<i class="bi bi-check-circle text-success"></i> #' + n.id : (n.erro ? '<span class="text-danger">' + meEsc(n.erro) + '</span>' : '...')}</td>
            <td>${n.anexado ? '<i class="bi bi-paperclip text-success"></i> anexado' : (n.pdf ? 'PDF baixado' : (n.pdfErro ? '<span class="text-danger">' + meEsc(n.pdfErro) + '</span>' : '...'))}</td>
            <td>${n.semEmail && !n.emailEnviado ? '<span class="text-muted" title="Multa por não identificação do infrator: e-mail não é enviado (regra)"><i class="bi bi-envelope-slash"></i> não enviar (NIC)</span>' : n.emailEnviado ? '<i class="bi bi-envelope-check text-success"></i> enviado' : (n.id && ['aguardando-email', 'fim'].includes(x.fase) ? `<button class="btn btn-sm btn-outline-primary py-0" onclick="detranAbrirEmail(${n.id})"><i class="bi bi-envelope"></i> preparar</button>` : '')}</td>
        </tr>`).join('');
    const placaAtualUi = x.fila[x.atual]?.placa;
    const porVeiculoHtml = lote ? (x.filaOriginal || x.fila).map(v => {
        const p = x.porVeiculo[v.placa];
        const st = !p ? (v.placa === placaAtualUi && !['fim', 'erro'].includes(x.fase) ? '<span class="text-primary">consultando...</span>' : '<span class="text-muted">aguardando</span>')
            : (p.tipoErro === 'outra_uf' || (p.erro && /^N[ÃA]O REGISTRADO EM SC/i.test(p.erro)) ? '<span class="text-warning">🏳️ veículo de outra UF</span>'
                : p.erro ? `<span class="text-danger">${meEsc(p.erro)}</span>`
                : p.encontradas != null ? `${p.encontradas} em aberto · ${p.boletos} boleto(s) · ${p.novas} nova(s) · ${p.codigos} código(s)`
                : '<span class="text-success">✓ consultado (rodada anterior)</span>');
        return `<tr><td>${meEsc(v.placa)}</td><td>${st}</td></tr>`;
    }).join('') : '';

    const botoes = [];
    if(x.fase === 'aguardando-anexo') botoes.push('<button class="btn btn-primary" onclick="detranAnexarPdfs()"><i class="bi bi-google"></i> Conectar Google e anexar os PDFs</button>');
    if(x.fase === 'aguardando-email') botoes.push(`<button class="btn btn-primary" onclick="detranIniciarEmails()"><i class="bi bi-envelope"></i> Preparar e-mail${x.novas.filter(detranEmailPendente).length > 1 ? 's' : ''} das infrações novas</button>`);
    if(lote && !['fim', 'erro', 'aguardando-anexo', 'aguardando-email', 'anexando'].includes(x.fase)) botoes.push('<button class="btn btn-outline-danger" onclick="detranParar()">Parar a consulta</button>');
    if(lote && ['fim', 'erro', 'aguardando-anexo', 'aguardando-email'].includes(x.fase)){
        const prog = detranProgressoPendente();
        if(prog) botoes.push(
            '<button class="btn btn-success" onclick="detranContinuarConsulta()"><i class="bi bi-play-fill"></i> Continuar consulta</button>',
            '<button class="btn btn-outline-secondary" onclick="detranReiniciarConsulta()"><i class="bi bi-arrow-counterclockwise"></i> Reiniciar consulta</button>'
        );
    }
    if(x.fase === 'fim') botoes.push('<button class="btn btn-outline-primary" onclick="detranVerRelatorio()"><i class="bi bi-file-earmark-pdf"></i> Ver relatório</button>');

    const totalFrotaUi = (x.filaOriginal || x.fila).length;
    const placaUnicaUi = meEsc((x.fila[0] || (x.filaOriginal || [])[0] || {}).placa || '');
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-search"></i> Consulta DETRAN/SC – ${lote ? `frota (${Math.min(Object.keys(x.porVeiculo).length + (['consultando', 'baixando'].includes(x.fase) ? 1 : 0), totalFrotaUi)}/${totalFrotaUi})` : placaUnicaUi}</h5>
            <button type="button" class="btn-close" onclick="detranFechar()"></button>
        </div>
        <div class="modal-body">
            ${x.aviso ? `<div class="alert alert-${x.aviso.tipo} py-2">${x.aviso.html}</div>` : ''}
            <div class="row g-2 mb-3">
                ${[
                    [lote ? 'Placas consultadas' : 'Placa consultada', lote ? `${Object.keys(x.porVeiculo).length} de ${totalFrotaUi}` : placaUnicaUi],
                    ['Multas em aberto no DETRAN', r.encontradas],
                    ['Boletos no DETRAN', r.boletos],
                    ['Novas infrações cadastradas', r.novas],
                    ['Códigos de barras inseridos', r.codigos],
                    ['Documentos anexados', r.anexos],
                    ['E-mails enviados', r.emails],
                    ['Consulta', r.em ? meEsc(detranHoraBr(new Date(r.em))) : 'em andamento']
                ].map(([t, v]) => `<div class="col-6 col-md-3"><div class="border rounded p-2 h-100"><div class="small text-muted">${t}</div><div class="fw-bold">${v}</div></div></div>`).join('')}
            </div>
            ${x.novas.length ? `
            <h6>Infrações novas</h6>
            <div class="table-responsive mb-3"><table class="table table-sm align-middle mb-0">
                <thead><tr><th>Placa</th><th>Auto</th><th>Data</th><th class="text-end">Valor</th><th>Limite defesa/indicação</th><th>Cadastro</th><th>PDF</th><th>E-mail</th></tr></thead>
                <tbody>${novasHtml}</tbody>
            </table></div>` : ''}
            ${r.pendencias.length ? `<h6>Pendências / avisos</h6><ul class="small">${pend}</ul>` : ''}
            ${lote ? `<details class="mb-2"><summary class="small">Por placa</summary><table class="table table-sm small mb-0"><tbody>${porVeiculoHtml}</tbody></table></details>` : ''}
            <details ${x.fase === 'fim' ? '' : 'open'}><summary class="small">Andamento</summary><div class="mt-1">${linhasLog}</div></details>
        </div>
        <div class="modal-footer">
            ${botoes.join('')}
            <button class="btn btn-outline-secondary" onclick="detranFechar()">Fechar</button>
        </div>`;
}

// ====================================================================== relatório (para visualizar / salvar em PDF / enviar por e-mail)
// Mesmo padrão já usado no sistema (Relatório de Cobrança de Terceiros,
// Nota de Locação): documento HTML autocontido, sem depender de biblioteca
// nenhuma, aberto numa aba nova, pronto para "Imprimir / Salvar em PDF" -
// o PDF salvo dali é o arquivo que o Sérgio anexa/envia por e-mail do jeito
// que preferir (Gmail, Outlook...). Pedido 2026-12-17: resumo + infrações
// novas + pendências (sem o log/andamento e sem o detalhe por placa).
function detranMontarHtmlRelatorio(x){
    const r = x.resumo;
    const lote = !!x.geral && (x.filaOriginal || x.fila).length > 1;
    const totalFrota = (x.filaOriginal || x.fila).length;
    const escopo = lote ? `Frota - ${totalFrota} veículo${totalFrota > 1 ? 's' : ''}` : meEsc((x.fila[0] || (x.filaOriginal || [])[0] || {}).placa || '');
    const geradoEm = new Date().toLocaleString('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
    const concluidaEm = r.em ? detranHoraBr(new Date(r.em)) : geradoEm;

    const stats = [
        [lote ? 'Placas consultadas' : 'Placa consultada', lote ? `${Object.keys(x.porVeiculo).length} de ${totalFrota}` : escopo],
        ['Multas em aberto no DETRAN', r.encontradas],
        ['Boletos no DETRAN', r.boletos],
        ['Novas infrações cadastradas', r.novas],
        ['Códigos de barras inseridos', r.codigos],
        ['Documentos anexados', r.anexos],
        ['E-mails enviados', r.emails],
        ['Consulta concluída em', meEsc(concluidaEm)]
    ];
    const statsHtml = stats.map(([t, v]) => `<div class="stat"><div class="rotulo">${t}</div><div class="valor">${v}</div></div>`).join('');

    const statusCadastro = n => n.id ? `Cadastrada (#${n.id})` : (n.erro ? `Não cadastrada - ${meEsc(n.erro)}` : 'Não cadastrada');
    const statusPdf = n => n.anexado ? 'Anexado' : (n.pdf ? 'PDF baixado, ainda não anexado' : (n.pdfErro ? meEsc(n.pdfErro) : 'Pendente'));
    const statusEmail = n => (n.semEmail && !n.emailEnviado) ? 'Não enviar (não identificação do infrator)' : (n.emailEnviado ? `Enviado em ${meEsc(detranHoraBr(new Date(n.emailEnviado)))}` : 'Pendente');

    const novasHtml = (x.novas || []).map(n => `
        <tr>
            <td>${meEsc(n.placa)}</td>
            <td>${meEsc(n.registro.numero_auto)}${detranEhDnit(n.registro.orgao_autuador) ? ' (DNIT)' : ''}</td>
            <td>${n.registro.data_infracao ? meFmtData(n.registro.data_infracao) : ''}</td>
            <td class="text-end">R$ ${meFmtValor(n.registro.valor)}</td>
            <td>${n.registro.data_limite_defesa ? meFmtData(n.registro.data_limite_defesa) : 'sem data'}</td>
            <td>${statusCadastro(n)}</td>
            <td>${statusPdf(n)}</td>
            <td>${statusEmail(n)}</td>
        </tr>`).join('');

    const pendHtml = (r.pendencias || []).map(p => `<li>${p}</li>`).join('');

    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<title>Relatório da Consulta DETRAN/SC</title>
<style>
    @page { margin: 0; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; padding: 24px; }
    @media print { body { padding: 16mm 14mm; } }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .subtitulo { color: #555; font-size: 13px; margin-bottom: 20px; }
    .stats { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 20px; }
    .stat { border: 1px solid #ccc; border-radius: 4px; padding: 8px 12px; min-width: 150px; }
    .stat .rotulo { font-size: 11px; color: #555; }
    .stat .valor { font-size: 16px; font-weight: bold; }
    h2 { font-size: 15px; margin: 24px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #ccc; padding: 5px 7px; }
    th { background: #f0f0f0; text-align: left; }
    ul.pendencias { font-size: 12px; padding-left: 20px; }
    .sem-pendencia { font-size: 12px; color: #555; }
    .toolbar { margin-bottom: 20px; }
    .toolbar button { padding: 8px 16px; margin-right: 8px; font-size: 14px; cursor: pointer; }
    @media print { .toolbar { display: none !important; } }
</style>
</head>
<body>
    <div class="toolbar">
        <button onclick="window.print()">Imprimir / Salvar em PDF</button>
        <button onclick="window.close()">Fechar</button>
    </div>
    <h1>Relatório da Consulta DETRAN/SC</h1>
    <div class="subtitulo">${escopo} - gerado em ${geradoEm}</div>
    <div class="stats">${statsHtml}</div>
    <h2>Infrações novas cadastradas (${(x.novas || []).length})</h2>
    ${(x.novas || []).length ? `<table>
        <thead><tr><th>Placa</th><th>Auto</th><th>Data</th><th class="text-end">Valor</th><th>Limite defesa/indicação</th><th>Cadastro</th><th>Documento</th><th>E-mail</th></tr></thead>
        <tbody>${novasHtml}</tbody>
    </table>` : '<div class="sem-pendencia">Nenhuma infração nova nesta consulta.</div>'}
    <h2>Pendências / avisos (${(r.pendencias || []).length})</h2>
    ${(r.pendencias || []).length ? `<ul class="pendencias">${pendHtml}</ul>` : '<div class="sem-pendencia">Nenhuma pendência.</div>'}
</body>
</html>`;
}

// Botão "Ver relatório" (rodapé do modal, disponível quando a consulta termina).
function detranVerRelatorio(){
    const x = detranExec;
    if(!x) return;
    const html = detranMontarHtmlRelatorio(x);
    const janela = window.open('', '_blank');
    if(!janela){
        alert('O navegador bloqueou a abertura da nova aba. Permita pop-ups para este site e tente de novo.');
        return;
    }
    janela.document.write(html);
    janela.document.close();
}

// -------------------------------------------------- "Último relatório" (ícone fora do modal)
// Salva um retrato (snapshot) serializável da consulta que acabou de terminar
// - mesmo formato de "novas" já usado em detranProgressoSalvar (sem o blob do
// PDF, que não dá para guardar no localStorage) - para o botão "Último
// relatório" poder reabrir o mesmo relatório depois, mesmo sem nenhuma
// consulta rodando (página recarregada, navegador reaberto, ou consulta de
// placa única que nunca usa alugarDetranProgresso).
function detranSalvarUltimoRelatorio(){
    const x = detranExec;
    if(!x) return;
    try {
        const novas = (x.novas || []).map(n => ({
            id: n.id || null, placa: n.placa, numeroAuto: n.numeroAuto, registro: n.registro,
            erro: n.erro || null, anexado: !!n.anexado, emailEnviado: n.emailEnviado || null,
            semEmail: !!n.semEmail,
            pdfErro: n.pdfErro || (n.id && !n.anexado && !n.pdf ? 'PDF ainda não anexado' : null)
        }));
        const dados = {
            versao: 1,
            geral: !!x.geral,
            concluidaEm: x.resumo.em || new Date().toISOString(),
            fila: (x.filaOriginal || x.fila || []).map(v => ({id: v.id, placa: v.placa, renavam: v.renavam})),
            porVeiculo: x.porVeiculo || {},
            resumo: x.resumo,
            novas
        };
        localStorage.setItem(DETRAN_ULTIMO_RELATORIO_CHAVE, JSON.stringify(dados));
    } catch(e){}
    detranAtualizarBotaoUltimoRelatorio();
}

function detranUltimoRelatorioLer(){
    try { return JSON.parse(localStorage.getItem(DETRAN_ULTIMO_RELATORIO_CHAVE) || 'null'); } catch(e){ return null; }
}

// Botão fora do modal, ao lado de "Consultar DETRAN" - funciona mesmo sem
// nenhuma consulta rodando nesta aba (lê só o que foi salvo da última vez).
function detranVerUltimoRelatorio(){
    const dados = detranUltimoRelatorioLer();
    if(!dados){
        alert('Ainda não há nenhuma consulta DETRAN concluída nesta máquina.');
        return;
    }
    const x = {geral: dados.geral, fila: dados.fila, filaOriginal: dados.fila, porVeiculo: dados.porVeiculo, resumo: dados.resumo, novas: dados.novas};
    const html = detranMontarHtmlRelatorio(x);
    const janela = window.open('', '_blank');
    if(!janela){
        alert('O navegador bloqueou a abertura da nova aba. Permita pop-ups para este site e tente de novo.');
        return;
    }
    janela.document.write(html);
    janela.document.close();
}

function detranAtualizarBotaoUltimoRelatorio(){
    const b = document.getElementById('btnUltimoRelatorioDetran');
    if(!b) return;
    const dados = detranUltimoRelatorioLer();
    b.disabled = !dados;
    b.title = dados
        ? `Ver o relatório da última consulta DETRAN concluída (${detranHoraBr(new Date(dados.concluidaEm))})`
        : 'Nenhuma consulta DETRAN concluída ainda nesta máquina';
}

function detranLog(html, cls){
    if(!detranExec) return;
    detranExec.log.push({hora: new Date().toLocaleTimeString('pt-BR'), html, cls});
    detranDesenhar();
}

function detranPendencia(html){
    if(!detranExec.resumo.pendencias.includes(html)) detranExec.resumo.pendencias.push(html);
}

function detranFechar(){
    const x = detranExec;
    if(x && !['fim', 'erro', 'aguardando-anexo', 'aguardando-email'].includes(x.fase) && !confirm('A consulta ainda não terminou. Fechar mesmo assim? (ela para aqui; o que já foi gravado continua gravado)')) return;
    if(x && !['fim', 'erro', 'aguardando-anexo', 'aguardando-email'].includes(x.fase)){
        x.parado = true;
        detranFinalizar();
    }
    esconderModal(document.getElementById('modalConsultaDetran'));
}

function detranParar(){
    const x = detranExec;
    if(!x || !confirm('Parar a consulta da frota depois da placa atual?')) return;
    x.parado = true;
    detranProgressoSalvar();
    detranLog('Parada pedida pelo usuário - o progresso já foi salvo e pode ser retomado em "Continuar consulta".', 'text-warning');
}

// ====================================================================== ponte com a aba do DETRAN
function detranEnviar(msg){
    const x = detranExec;
    if(!x || !x.janela || x.janela.closed) return false;
    try {
        x.janela.postMessage(Object.assign({canal: DETRAN_CANAL, id: x.id}, msg), DETRAN_ORIGEM);
        return true;
    } catch(e){ return false; }
}

function detranLimparTimers(){
    const x = detranExec;
    if(!x) return;
    clearInterval(x.timerPing);
    clearTimeout(x.timerAviso);
    clearTimeout(x.timerVeiculo);
    clearTimeout(x.timerPdfs);
    clearTimeout(x.timerLote);
}

// Manda o pedido do veículo atual até a ponte responder (ack). Também volta
// a mandar depois de um login (a página recarrega e a ponte precisa do pedido).
function detranPingar(){
    const x = detranExec;
    const v = x.fila[x.atual];
    clearInterval(x.timerPing);
    const pedido = {tipo: 'consultar', placa: v.placa, renavam: String(v.renavam).replace(/\D/g, '')};
    detranEnviar(pedido);
    x.timerPing = setInterval(() => detranEnviar(pedido), 1500);
}

// Última rede de proteção: se a página for fechada/atualizada no meio da
// consulta sem passar por "Parar", salva o que já tiver (o veículo em
// andamento, se houver, continua sem porVeiculo e vira pendente ao retomar).
if(typeof window !== 'undefined') window.addEventListener('beforeunload', () => {
    if(detranExec && detranExec.geral && detranExec.fase !== 'fim') detranProgressoSalvar();
});

if(typeof window !== 'undefined') window.addEventListener('message', e => {
    if(e.origin !== DETRAN_ORIGEM) return;
    const d = e.data;
    const x = detranExec;
    if(!d || d.canal !== DETRAN_CANAL || !x || d.id !== x.id) return;
    detranReceber(d).catch(err => {
        detranLog('Erro: ' + meEsc(err.message), 'text-danger');
        detranVeiculoComErro('erro no sistema: ' + err.message);
    });
});

async function detranReceber(d){
    const x = detranExec;
    switch(d.tipo){
        case 'ack':
            clearInterval(x.timerPing);
            clearTimeout(x.timerAviso);
            if(x.aviso && x.aviso.ponte) x.aviso = null;
            if(!x.ack){
                x.ack = true;
                detranLog('Aba do DETRAN conectada.');
            }
            // Tempo máximo por placa (o DETRAN às vezes não devolve nada).
            clearTimeout(x.timerVeiculo);
            x.timerVeiculo = setTimeout(() => detranVeiculoComErro('o DETRAN não respondeu em 2 minutos'), 120000);
            break;
        case 'status':
            detranLog(meEsc(`${x.fila[x.atual].placa}: ${d.texto}`));
            break;
        case 'login':
            clearTimeout(x.timerVeiculo);
            x.aviso = {tipo: 'warning', html: '<b>Faça o login no DETRAN (gov.br)</b> na aba do DETRAN. Depois do login, se a consulta não continuar sozinha, clique no favorito <b>Ponte DETRAN</b> nessa aba.'};
            detranLog('O DETRAN pediu login (gov.br) - aguardando o usuário.', 'text-warning');
            detranPingar();
            break;
        case 'erro':
            detranVeiculoComErro(d.texto);
            break;
        case 'dados':
            await detranProcessarDados(d);
            break;
        case 'pdf':
            detranReceberPdf(d);
            break;
        case 'pdfs-fim':
            if(x.fase === 'baixando'){ clearTimeout(x.timerPdfs); detranIniciarBoletosOuProximo(); }
            break;
        case 'boleto':
            detranReceberBoleto(d);
            break;
        case 'boletos-fim':
            if(x.fase === 'baixando-boleto'){ clearTimeout(x.timerBoletos); detranProximoVeiculo(); }
            break;
    }
}

// ====================================================================== anexar a cada placa (não só no fim da fila)
// Pedido do Sérgio 2026-12-18: o PDF da infração e o boleto já baixados
// (ficam só na memória da aba) viravam pendência de anexar manualmente se a
// consulta fosse interrompida (ex.: limite de consultas do DETRAN) antes do
// passo de anexar, que só acontecia no fim de toda a fila. Agora, sempre que
// já existir um token do Google válido (sem precisar abrir popup de login no
// meio da consulta - só funciona como resposta direta a um clique), cada PDF/
// boleto é enviado ao Drive e vinculado na multa assim que a placa dele é
// concluída, placa por placa - o que já foi processado fica salvo de
// verdade, não só na memória do navegador.

// Pede (sem esperar) o token do Google logo no clique de "Consultar DETRAN" /
// "Continuar consulta" - é a única chance de abrir o popup de login sem o
// Chrome bloquear. Se já houver um token válido, ou se o Google não estiver
// configurado, não faz nada. Falhas aqui não atrapalham a consulta: o fluxo
// de sempre (perguntar no fim, botão "Conectar Google e anexar os PDFs")
// continua funcionando normalmente.
function detranPedirGoogleJaNoClique(){
    try {
        if(typeof googleConfigurado !== 'function' || !googleConfigurado()) return;
        if(typeof googleToken !== 'undefined' && googleToken && googleToken.expira_em > Date.now() + 60000) return;
        if(typeof obterTokenGoogle === 'function') obterTokenGoogle().catch(() => {});
    } catch(e){}
}

// Núcleo do anexo: envia ao Drive e grava em multas_terceiros_anexos tudo que
// estiver pendente agora (x.novas, x.pdfsAuto e x.boletos). Assume que já
// existe um token Google válido - quem chama é quem decide se pode rodar.
// Só recarrega a lista de anexos/e-mails (consulta + redesenho) se algo foi
// de fato anexado nesta passada - evita um recarregamento completo a cada
// placa quando não há nada novo para anexar ainda (o normal na maior parte
// das placas, já que PDF/boleto só existem quando há infração nova ou
// backfill).
async function detranAnexarPendentesNucleo(x){
    let algoAnexado = false;
    for(const n of x.novas.filter(n => n.id && n.pdf && !n.anexado)){
        try {
            const {data: ja} = await supabaseClient.from('multas_terceiros_anexos').select('id').eq('multa_id', n.id).eq('tipo', 'auto');
            if((ja || []).length){ n.anexado = true; continue; }
            const multa = multaPorId(n.id) || {id: n.id, numero_auto: n.registro.numero_auto, veiculos_terceiros: {placa: n.placa}};
            const up = await driveEnviarPdf(n.pdf, nomeNoDrive(multa, 'auto', n.pdf.name));
            const {error} = await supabaseClient.from('multas_terceiros_anexos').insert({
                multa_id: n.id, tipo: 'auto', nome_arquivo: n.pdf.name, tamanho: n.pdf.size,
                drive_file_id: up.id, usuario: localStorage.getItem('usuarioLogado') || null
            });
            if(error){
                try { await driveLixeira(up.id); } catch(e){}
                throw new Error(error.message);
            }
            n.anexado = true;
            algoAnexado = true;
            x.resumo.anexos++;
            detranLog(`${meEsc(n.placa)} / ${meEsc(n.registro.numero_auto)}: PDF anexado no clipe da multa #${n.id}.`, 'text-success');
            detranProgressoSalvar();
        } catch(e){
            n.pdfErro = e.message;
            detranPendencia(`${meEsc(n.placa)} / ${meEsc(n.registro.numero_auto)}: PDF não anexado (${meEsc(e.message)}). Anexe manualmente pelo clipe.`);
        }
    }
    for(const p of (x.pdfsAuto || []).filter(p => p.pdf && !p.anexado)){
        try {
            const {data: ja} = await supabaseClient.from('multas_terceiros_anexos').select('id').eq('multa_id', p.multaId).eq('tipo', 'auto');
            if((ja || []).length){ p.anexado = true; continue; }
            const multa = multaPorId(p.multaId) || {id: p.multaId, numero_auto: p.numeroAuto, veiculos_terceiros: {placa: p.placa}};
            const up = await driveEnviarPdf(p.pdf, nomeNoDrive(multa, 'auto', p.pdf.name));
            const {error} = await supabaseClient.from('multas_terceiros_anexos').insert({
                multa_id: p.multaId, tipo: 'auto', nome_arquivo: p.pdf.name, tamanho: p.pdf.size,
                drive_file_id: up.id, usuario: localStorage.getItem('usuarioLogado') || null
            });
            if(error){
                try { await driveLixeira(up.id); } catch(e){}
                throw new Error(error.message);
            }
            p.anexado = true;
            algoAnexado = true;
            x.resumo.anexos++;
            detranLog(`${meEsc(p.placa)} / ${meEsc(p.numeroAuto)}: PDF da infração já cadastrada anexado no clipe da multa #${p.multaId}.`, 'text-success');
            detranProgressoSalvar();
        } catch(e){
            p.pdfErro = e.message;
            detranPendencia(`${meEsc(p.placa)} / ${meEsc(p.numeroAuto)}: PDF não anexado (${meEsc(e.message)}). Anexe manualmente pelo clipe.`);
        }
    }
    for(const b of (x.boletos || []).filter(b => b.pdf && !b.anexado)){
        try {
            const multa = multaPorId(b.multaId) || {id: b.multaId, numero_auto: b.numeroAuto, veiculos_terceiros: {placa: b.placa}};
            await anexarOuSubstituirBoleto(multa, b.pdf);
            b.anexado = true;
            algoAnexado = true;
            x.resumo.anexos++;
            detranLog(`${meEsc(b.placa)} / ${meEsc(b.numeroAuto)}: boleto anexado no ícone de boleto da multa #${b.multaId}.`, 'text-success');
            detranProgressoSalvar();
        } catch(e){
            b.pdfErro = e.message;
            detranPendencia(`${meEsc(b.placa)} / ${meEsc(b.numeroAuto)}: boleto não anexado (${meEsc(e.message)}). Anexe manualmente pelo ícone de boleto.`);
        }
    }
    if(algoAnexado) await recarregarAnexosEmails();
}

// Encadeia as chamadas (nunca roda duas ao mesmo tempo sobre o mesmo x) -
// importante porque o anexo por placa roda em paralelo com a consulta da
// próxima placa, e o anexo final (fim da fila/Parar) precisa esperar
// qualquer anexo por placa que ainda esteja em andamento, em vez de rodar
// por cima e achar que não há nada pendente.
function detranAnexarPendentes(x){
    const anterior = x.anexoPromise || Promise.resolve();
    const atual = anterior.then(() => detranAnexarPendentesNucleo(x)).catch(() => {});
    x.anexoPromise = atual;
    return atual.finally(() => { if(x.anexoPromise === atual) x.anexoPromise = null; });
}

// Chamado a cada placa concluída (de detranProximoVeiculo). Só roda se já
// houver um token Google válido agora - nunca pede login no meio da
// consulta (evita popup bloqueado). Sem token válido, os PDFs/boletos desta
// placa ficam como sempre funcionou: pendentes para o anexo do fim da fila
// (ou para "Conectar Google e anexar os PDFs").
function detranAnexarAgoraSePossivel(){
    const x = detranExec;
    if(!x || !(typeof googleToken !== 'undefined' && googleToken && googleToken.expira_em > Date.now() + 60000)) return;
    detranAnexarPendentes(x).then(() => { if(detranExec === x) detranDesenhar(); });
}

// Clique no botão "Consultar DETRAN".
async function consultarDetran(){

    const placa = document.getElementById('filtroPlaca')?.value || '';
    let fila, fora = null, filaCompleta, statusDbContinuando = null;
    if(placa){
        const veic = (veiculosCache || []).find(v => v.placa === placa);
        if(!veic){ alert('Veículo não encontrado.'); return; }
        if(!detranPlacaLiberada(placa)){ alert(`Consultar DETRAN está em fase de teste, liberado só para: ${DETRAN_PLACAS_LIBERADAS.join(', ')}.`); return; }
        if(!veic.renavam){ alert('Este veículo não tem Renavam cadastrado - o DETRAN exige placa + Renavam.'); return; }
        fila = [veic];
        filaCompleta = fila;
    } else {
        if(!detranStatusVeiculos){ detranCarregarStatus(); alert('Carregando a situação dos veículos de terceiros (ativo/inativo)... clique de novo em alguns segundos.'); return; }
        fora = detranSepararFrota((veiculosCache || []).filter(v => detranPlacaLiberada(v.placa))
            .map(v => Object.assign({}, v, {situacao: v.situacao || detranStatusVeiculos.get(v.placa) || ''})));
        fila = fora.consultar;
        filaCompleta = fila;
        if(fila.length === 0){ alert('Nenhum veículo de terceiro ativo com Renavam para consultar.'); return; }

        // Pedido do Sérgio 2026-12-18: clicar em "Consultar DETRAN" de novo não
        // pode voltar a consultar todo mundo do zero quando já existe uma
        // consulta anterior interrompida. A situação de cada veículo no banco
        // (consulta_detran_status) é a fonte de verdade entre computadores/
        // navegadores diferentes, MAS o progresso local (localStorage) desta
        // aba também conta - é ele que carrega o histórico de antes desta
        // coluna existir, então ignorá-lo faria a pergunta nunca aparecer
        // para quem já vinha consultando desde antes desta atualização.
        const progLocal = detranProgressoPendente();
        const statusDb = await detranStatusResumoDb(fila);
        const temPendenciaDb = !!(statusDb && statusDb.concluidos.length > 0 && statusDb.pendentes.length > 0);
        const temPendenciaLocal = !!progLocal;
        if(temPendenciaDb || temPendenciaLocal){
            let total, feitos, faltam;
            if(temPendenciaLocal){
                const pv = progLocal.porVeiculo || {};
                feitos = progLocal.fila.filter(v => detranVeiculoConcluido(pv[v.placa])).length;
                total = progLocal.fila.length;
                faltam = total - feitos;
            } else {
                total = statusDb.total; feitos = statusDb.concluidos.length; faltam = statusDb.pendentes.length;
            }
            const escolha = await detranAbrirEscolhaRetomar(total, feitos, faltam);
            if(!escolha) return;
            if(escolha === 'continuar'){
                if(progLocal){ detranContinuarConsulta(); return; }
                // Sem progresso salvo nesta aba (navegador trocado/limpo) -
                // continua só com base no banco: fila reduzida aos pendentes,
                // seguindo o fluxo normal abaixo (nada do que já foi gravado -
                // multas, códigos, anexos, e-mails - é perdido ou refeito).
                fila = statusDb.pendentes;
                statusDbContinuando = statusDb;
            } else {
                // 'tudo': reconsulta a frota inteira, inclusive os já
                // concluídos (e os de outra UF - é o momento certo pra
                // reconferir, ex. depois de corrigir um Renavam errado).
                if(!confirm(`Consultar no DETRAN todos os ${fila.length} veículos de terceiros ativos com Renavam de novo, do início?\n\nOs dados já gravados (multas, códigos de barras, documentos anexados e e-mails enviados) NÃO são apagados - só o controle de quem já foi consultado é zerado.`)) return;
                detranProgressoLimpar();
                await detranStatusResetarTodos(fila);
            }
        } else {
            if(!confirm(`Consultar no DETRAN os ${fila.length} veículos de terceiros ativos com Renavam?\n\nLeva cerca de 15 a 30 segundos por placa. Infrações novas são cadastradas e códigos de barras inseridos; e-mails só são enviados depois, quando você clicar em ENVIAR em cada um.${fora.semRenavam.length ? `\n\nSem Renavam (não serão consultados): ${fora.semRenavam.map(v => v.placa).join(', ')}` : ''}`)) return;
        }
    }
    await detranIniciarExecucao(fila, filaCompleta, {fora, statusDbContinuando, geral: !placa});
}

// ====================================================================== motor compartilhado: começa de fato a execução
// Extraído de consultarDetran() (2026-12-18) para ser reaproveitado pelas
// novas opções do menu "Consultar DETRAN" (todos / continuar / seleção
// manual / por quantidade) - o comportamento é idêntico ao que já existia,
// só reorganizado para não duplicar os ~30 linhas que abrem a aba do DETRAN,
// montam detranExec e iniciam o primeiro veículo.
async function detranIniciarExecucao(fila, filaCompleta, opcoes){
    opcoes = opcoes || {};
    const fora = opcoes.fora || null;
    const statusDbContinuando = opcoes.statusDbContinuando || null;
    const geral = !!opcoes.geral;

    if(!fila || !fila.length){ alert('Nenhum veículo para consultar.'); return false; }
    if(detranExec && !['fim', 'erro'].includes(detranExec.fase) && !confirm('Já existe uma consulta em andamento. Começar de novo?')) return false;

    // Abre já (resposta direta ao clique, senão o Chrome bloqueia). Em aba, para
    // a barra de favoritos aparecer (favorito "Ponte DETRAN").
    const janela = window.open(DETRAN_URL_CONSULTA, 'alugarDetranTerceiros');
    if(!janela){
        alert('O Chrome bloqueou a aba do DETRAN. Permita pop-ups para este site e tente de novo.');
        return false;
    }

    detranPedirGoogleJaNoClique();
    detranLimparTimers();

    const base = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    detranExec = {
        base, id: base + '-0', fila, filaOriginal: filaCompleta, atual: 0, janela, ack: false, fase: 'consultando',
        log: [], novas: [], boletos: [], pdfsAuto: [], anexoPromise: null, boletosDaPlacaAtual: [], pdfsAutoDaPlacaAtual: [], aviso: null, porVeiculo: {}, parado: false, geral, iniciadoEm: new Date().toISOString(),
        resumo: {encontradas: 0, boletos: 0, novas: 0, codigos: 0, anexos: 0, emails: 0, pendencias: [], em: null}
    };
    if(statusDbContinuando){
        // Preenche os já concluídos (rodada anterior, sem detalhe salvo aqui -
        // só o essencial pra não serem recontados nem retentados).
        statusDbContinuando.concluidos.forEach(v => {
            const s = statusDbContinuando.porId.get(v.id);
            detranExec.porVeiculo[v.placa] = s && s.consulta_detran_status === 'outra_uf'
                ? {erro: s.consulta_detran_detalhe || 'Veículo de outra UF.', tipoErro: 'outra_uf'}
                : {sucesso: true};
        });
        detranLog(`Consulta retomada pelo banco (sem progresso salvo nesta aba): ${fila.length} de ${filaCompleta.length} placa(s) restante(s).`, 'text-primary');
    }
    if(fora){
        fora.semRenavam.forEach(v => detranPendencia(`${meEsc(v.placa)}: sem Renavam no cadastro - não consultado.`));
        if(fora.vendidos.length) detranLog(`Inativos não consultados: ${fora.vendidos.map(v => meEsc(v.placa)).join(', ')}.`, 'text-muted');
    }
    if(detranExec.geral) detranProgressoSalvar();

    mostrarModal(detranModal());
    detranIniciarVeiculo();
    detranArmarAvisoPonte();
    return true;
}

// Modal simples (pedido do Sérgio 2026-12-18) com as duas opções - mostrado
// ao clicar "Consultar DETRAN" quando já existe uma consulta anterior da
// frota com placas concluídas E placas pendentes no banco. Devolve uma
// Promise: 'continuar' | 'tudo' | null (cancelou/fechou).
function detranAbrirEscolhaRetomar(total, feitos, faltam){
    return new Promise(resolve => {
        const el = garantirModal('modalDetranEscolha', 'modal-sm');
        el.setAttribute('data-bs-backdrop', 'static');
        let resolvido = false;
        const finalizar = valor => {
            if(resolvido) return;
            resolvido = true;
            esconderModal(el);
            resolve(valor);
        };
        el.addEventListener('hidden.bs.modal', () => finalizar(null), {once: true});
        el.querySelector('.modal-content').innerHTML = `
            <div class="modal-header">
                <h5 class="modal-title"><i class="bi bi-search"></i> Consulta DETRAN/SC da frota</h5>
                <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
            </div>
            <div class="modal-body">
                <p>Já existe uma consulta anterior: <b>${feitos}</b> de <b>${total}</b> veículo(s) já concluído(s) - faltam <b>${faltam}</b>.</p>
                <p class="mb-0">Como deseja continuar?</p>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn btn-success" id="btnDetranEscolhaContinuar"><i class="bi bi-play-fill"></i> Continuar de onde parou (${faltam})</button>
                <button type="button" class="btn btn-outline-secondary" id="btnDetranEscolhaTudo"><i class="bi bi-arrow-counterclockwise"></i> Consultar todos novamente (${total})</button>
            </div>`;
        el.querySelector('#btnDetranEscolhaContinuar').onclick = () => finalizar('continuar');
        el.querySelector('#btnDetranEscolhaTudo').onclick = () => finalizar('tudo');
        mostrarModal(el);
    });
}

// ====================================================================== menu "Consultar DETRAN" (pedido do Sérgio 2026-12-18)
// Clique no botão: com placa filtrada, mantém o comportamento de sempre
// (consulta só aquela placa, direto). Sem placa filtrada, abre este menu com
// as 4 opções pedidas, em vez de consultar direto ou perguntar só
// continuar/tudo como antes.
function detranCliqueConsultar(){
    const placa = document.getElementById('filtroPlaca')?.value || '';
    if(placa){ consultarDetran(); return; }
    detranAbrirMenuOpcoes();
}

async function detranAbrirMenuOpcoes(){
    if(!detranStatusVeiculos || !detranVeiculosInfo){
        detranCarregarStatus();
        alert('Carregando a situação dos veículos de terceiros... clique de novo em alguns segundos.');
        return;
    }
    const fora = detranSepararFrota((veiculosCache || []).filter(v => detranPlacaLiberada(v.placa))
        .map(v => Object.assign({}, v, {situacao: v.situacao || detranStatusVeiculos.get(v.placa) || ''})));
    const filaTotal = fora.consultar;

    const progLocal = detranProgressoPendente();
    let statusDb = null, temPendencia = !!progLocal;
    if(!temPendencia && filaTotal.length){
        statusDb = await detranStatusResumoDb(filaTotal);
        temPendencia = !!(statusDb && statusDb.concluidos.length > 0 && statusDb.pendentes.length > 0);
    }

    const el = garantirModal('modalDetranMenu', 'modal-sm');
    el.setAttribute('data-bs-backdrop', 'static');
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-search"></i> Consultar DETRAN/SC</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body d-grid gap-2">
            <button type="button" class="btn btn-outline-danger text-start" id="btnMenuTodos"><i class="bi bi-collection"></i> Consultar todos os veículos</button>
            <button type="button" class="btn btn-outline-success text-start" id="btnMenuContinuar" ${temPendencia ? '' : 'disabled title="Não há consulta anterior pendente"'}><i class="bi bi-play-fill"></i> Continuar consulta anterior</button>
            <button type="button" class="btn btn-outline-primary text-start" id="btnMenuManual"><i class="bi bi-ui-checks"></i> Selecionar placas manualmente</button>
            <button type="button" class="btn btn-outline-secondary text-start" id="btnMenuQtd"><i class="bi bi-sort-numeric-down"></i> Consultar por quantidade de veículos</button>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
        </div>`;
    el.querySelector('#btnMenuTodos').onclick = () => { esconderModal(el); detranMenuConsultarTodos(filaTotal, fora); };
    if(temPendencia) el.querySelector('#btnMenuContinuar').onclick = () => { esconderModal(el); detranMenuContinuar(progLocal, statusDb, filaTotal); };
    el.querySelector('#btnMenuManual').onclick = () => { esconderModal(el); detranAbrirSelecaoManual(fora); };
    el.querySelector('#btnMenuQtd').onclick = () => { esconderModal(el); detranAbrirPorQuantidade(filaTotal); };
    mostrarModal(el);
}

async function detranMenuConsultarTodos(filaTotal, fora){
    if(!filaTotal.length){ alert('Nenhum veículo de terceiro ativo com Renavam para consultar.'); return; }
    if(!confirm(`Consultar no DETRAN todos os ${filaTotal.length} veículos de terceiros ativos com Renavam, do início?\n\nOs dados já gravados (multas, códigos de barras, documentos anexados e e-mails enviados) NÃO são apagados - só o controle de quem já foi consultado é zerado.${fora.semRenavam.length ? `\n\nSem Renavam (não serão consultados): ${fora.semRenavam.map(v => v.placa).join(', ')}` : ''}`)) return;
    detranProgressoLimpar();
    await detranStatusResetarTodos(filaTotal);
    await detranIniciarExecucao(filaTotal, filaTotal, {fora, geral: true});
}

async function detranMenuContinuar(progLocal, statusDb, filaTotal){
    if(progLocal){ detranContinuarConsulta(); return; }
    if(!statusDb) statusDb = await detranStatusResumoDb(filaTotal);
    if(!statusDb || !statusDb.pendentes.length){ alert('Não há consulta anterior pendente.'); return; }
    await detranIniciarExecucao(statusDb.pendentes, filaTotal, {statusDbContinuando: statusDb, geral: true});
}

// -------------------------------------------------- "Selecionar placas manualmente"
// Lista todos os veículos de terceiros (ativos e inativos - quem está vendo a
// lista decide; inativo só fica sem o checkbox marcável se também não tiver
// Renavam), com busca por placa, filtro por proprietário e por UF, seleção
// múltipla e "desmarcar todos". Pedido do Sérgio 2026-12-18.
function detranAbrirSelecaoManual(fora){
    const porPlacaInfo = detranVeiculosInfo || new Map();
    const lista = (veiculosCache || []).filter(v => detranPlacaLiberada(v.placa)).map(v => {
        const info = porPlacaInfo.get(v.placa) || {};
        return Object.assign({}, v, {
            situacao: v.situacao || info.situacao || '',
            uf: v.uf || info.uf || '',
            consulta_detran_sucesso_em: info.consulta_detran_sucesso_em || null
        });
    }).sort((a, b) => String(a.placa).localeCompare(String(b.placa)));

    const proprietarios = [...new Set(lista.map(v => v.proprietario_nome).filter(Boolean))].sort();
    const ufs = [...new Set(lista.map(v => v.uf).filter(Boolean))].sort();

    const el = garantirModal('modalDetranManual', 'modal-lg');
    el.setAttribute('data-bs-backdrop', 'static');

    const linha = v => `<tr data-placa="${meEsc(v.placa)}" data-prop="${meEsc(v.proprietario_nome || '')}" data-uf="${meEsc(v.uf || '')}">
        <td><input type="checkbox" class="form-check-input chkManualPlaca" value="${meEsc(v.placa)}" ${v.renavam ? '' : 'disabled'} title="${v.renavam ? '' : 'Sem Renavam cadastrado - o DETRAN exige placa + Renavam'}"></td>
        <td>${meEsc(v.placa)}</td>
        <td>${meEsc(v.proprietario_nome || '')}</td>
        <td>${meEsc(v.uf || '')}</td>
        <td>${v.situacao !== 'ativo' ? '<span class="badge bg-secondary">inativo</span>' : ''}</td>
        <td class="small">${v.consulta_detran_sucesso_em ? meEsc(detranHoraBr(new Date(v.consulta_detran_sucesso_em))) : '<span class="text-muted">nunca</span>'}</td>
    </tr>`;

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-ui-checks"></i> Selecionar placas manualmente</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            <div class="row g-2 mb-2">
                <div class="col-12 col-md-5"><input type="text" class="form-control form-control-sm" id="manualBuscaPlaca" placeholder="Buscar por placa..."></div>
                <div class="col-7 col-md-4"><select class="form-select form-select-sm" id="manualFiltroProp"><option value="">Todos os proprietários</option>${proprietarios.map(p => `<option value="${meEsc(p)}">${meEsc(p)}</option>`).join('')}</select></div>
                <div class="col-5 col-md-3"><select class="form-select form-select-sm" id="manualFiltroUf"><option value="">Todos os estados</option>${ufs.map(u => `<option value="${meEsc(u)}">${meEsc(u)}</option>`).join('')}</select></div>
            </div>
            <div class="d-flex justify-content-between align-items-center mb-2">
                <div class="small text-muted"><span id="manualContagem">0</span> selecionada(s) de ${lista.length}</div>
                <button type="button" class="btn btn-sm btn-outline-secondary" id="manualDesmarcarTodos">Desmarcar todos</button>
            </div>
            <div class="table-responsive" style="max-height: 50vh;">
                <table class="table table-sm table-hover align-middle mb-0">
                    <thead><tr><th></th><th>Placa</th><th>Proprietário</th><th>UF</th><th>Situação</th><th>Última consulta c/ sucesso</th></tr></thead>
                    <tbody id="manualTbody">${lista.map(linha).join('')}</tbody>
                </table>
            </div>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-danger" id="manualConfirmar"><i class="bi bi-search"></i> Consultar selecionados</button>
            <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
        </div>`;

    const tbody = el.querySelector('#manualTbody');
    const contagemEl = el.querySelector('#manualContagem');
    const atualizarContagem = () => { contagemEl.textContent = tbody.querySelectorAll('.chkManualPlaca:checked').length; };
    tbody.addEventListener('change', e => { if(e.target.classList.contains('chkManualPlaca')) atualizarContagem(); });

    const aplicarFiltro = () => {
        const busca = (el.querySelector('#manualBuscaPlaca').value || '').trim().toUpperCase();
        const prop = el.querySelector('#manualFiltroProp').value;
        const uf = el.querySelector('#manualFiltroUf').value;
        tbody.querySelectorAll('tr').forEach(tr => {
            const ok = (!busca || tr.dataset.placa.toUpperCase().includes(busca))
                && (!prop || tr.dataset.prop === prop)
                && (!uf || tr.dataset.uf === uf);
            tr.classList.toggle('d-none', !ok);
        });
    };
    el.querySelector('#manualBuscaPlaca').oninput = aplicarFiltro;
    el.querySelector('#manualFiltroProp').onchange = aplicarFiltro;
    el.querySelector('#manualFiltroUf').onchange = aplicarFiltro;
    el.querySelector('#manualDesmarcarTodos').onclick = () => { tbody.querySelectorAll('.chkManualPlaca:checked').forEach(c => { c.checked = false; }); atualizarContagem(); };

    el.querySelector('#manualConfirmar').onclick = async () => {
        const placasSelecionadas = [...tbody.querySelectorAll('.chkManualPlaca:checked')].map(c => c.value);
        if(!placasSelecionadas.length){ alert('Selecione ao menos uma placa.'); return; }
        const porPlaca = new Map(lista.map(v => [v.placa, v]));
        const filaSel = placasSelecionadas.map(p => porPlaca.get(p)).filter(Boolean);
        esconderModal(el);
        await detranIniciarExecucao(filaSel, filaSel, {geral: true});
    };

    mostrarModal(el);
}

// -------------------------------------------------- "Consultar por quantidade de veículos"
// Prioriza: 1) nunca consultados com sucesso (consulta_detran_sucesso_em
// nulo), 2) depois os com a consulta bem-sucedida mais antiga. Pedido do
// Sérgio 2026-12-18.
function detranAbrirPorQuantidade(filaTotal){
    if(!filaTotal.length){ alert('Nenhum veículo de terceiro ativo com Renavam para consultar.'); return; }
    const el = garantirModal('modalDetranQtd', 'modal-sm');
    el.setAttribute('data-bs-backdrop', 'static');
    const sugestao = Math.min(25, filaTotal.length);
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-sort-numeric-down"></i> Consultar por quantidade</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            <label class="form-label small" for="qtdDetranInput">Quantos veículos deseja consultar agora?</label>
            <input type="number" min="1" max="${filaTotal.length}" value="${sugestao}" class="form-control" id="qtdDetranInput">
            <div class="form-text">Prioriza os veículos que nunca foram consultados com sucesso e, depois, os com a consulta bem-sucedida mais antiga. Total disponível: ${filaTotal.length}.</div>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-danger" id="qtdConfirmar"><i class="bi bi-search"></i> Consultar</button>
            <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
        </div>`;
    el.querySelector('#qtdConfirmar').onclick = async () => {
        const n = Math.max(1, Math.min(filaTotal.length, parseInt(el.querySelector('#qtdDetranInput').value, 10) || 0));
        if(!n){ alert('Informe uma quantidade válida.'); return; }
        const porPlacaInfo = detranVeiculosInfo || new Map();
        const tempo = v => {
            const info = porPlacaInfo.get(v.placa);
            return info && info.consulta_detran_sucesso_em ? new Date(info.consulta_detran_sucesso_em).getTime() : -1;
        };
        const ordenada = filaTotal.slice().sort((a, b) => tempo(a) - tempo(b));
        const filaSel = ordenada.slice(0, n);
        esconderModal(el);
        await detranIniciarExecucao(filaSel, filaSel, {geral: true});
    };
    mostrarModal(el);
}

// Mensagem de ajuda quando a aba do DETRAN não confirma em 12s (ponte não
// respondeu). Usada ao começar e também ao retomar uma consulta.
function detranArmarAvisoPonte(){
    const x = detranExec;
    x.timerAviso = setTimeout(() => {
        if(x !== detranExec || x.ack) return;
        x.aviso = {tipo: 'warning', ponte: true, html: `<b>A aba do DETRAN abriu, mas a "Ponte DETRAN" não respondeu</b> (por isso placa e Renavam não foram preenchidos). Use UMA das opções:<br>
            <b>A) Favorito (sem instalar nada):</b> arraste este botão para a barra de favoritos do Chrome
            <a class="btn btn-sm btn-danger py-0 mx-1" href="${DETRAN_FAVORITO}" onclick="alert('Arraste este botão para a barra de favoritos (Ctrl+Shift+B mostra a barra). Depois, na aba do DETRAN, clique no favorito.'); return false;"><i class="bi bi-bookmark-star"></i> Ponte DETRAN</a>
            e depois clique nele <b>na aba do DETRAN</b> — a consulta começa na hora.<br>
            <b>B) Tampermonkey:</b> com a extensão instalada, abra <a href="${DETRAN_URL_SCRIPT}" target="_blank" rel="noopener">o script</a> e clique em Instalar; em <i>chrome://extensions</i> &gt; Tampermonkey &gt; Detalhes, ligue <b>"Permitir scripts de usuário"</b>. Depois feche a aba do DETRAN e clique em Consultar DETRAN de novo.<br>
            Se o DETRAN pedir login (gov.br), entre primeiro. A consulta continua esperando.`};
        detranDesenhar();
    }, 12000);
}

// "Continuar consulta": retoma de onde parou, sem consultar de novo os
// veículos já processados com sucesso. Veículos com erro/tempo esgotado e os
// que nunca chegaram a ser tentados voltam para a fila.
function detranContinuarConsulta(){
    const prog = detranProgressoPendente();
    if(!prog){ alert('Não há consulta da frota interrompida para continuar.'); detranAtualizarBotoesRetomar(); return; }
    if(detranExec && detranExec.geral && !['fim', 'erro'].includes(detranExec.fase) && !confirm('Já existe uma consulta em andamento nesta aba. Continuar mesmo assim?')) return;

    const porVeiculo = prog.porVeiculo || {};
    const pendentes = prog.fila.filter(v => !detranVeiculoConcluido(porVeiculo[v.placa]));

    detranLimparTimers();
    let janela = null;
    if(pendentes.length){
        janela = window.open(DETRAN_URL_CONSULTA, 'alugarDetranTerceiros');
        if(!janela){ alert('O Chrome bloqueou a aba do DETRAN. Permita pop-ups para este site e tente de novo.'); return; }
        detranPedirGoogleJaNoClique();
    }

    const base = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    detranExec = {
        base, id: base + '-0', fila: pendentes, filaOriginal: prog.fila, atual: 0, janela, ack: false,
        fase: pendentes.length ? 'consultando' : 'fim',
        log: prog.log || [], novas: (prog.novas || []).map(n => Object.assign({}, n)),
        boletos: (prog.boletos || []).map(b => Object.assign({}, b)),
        pdfsAuto: (prog.pdfsAuto || []).map(p => Object.assign({}, p)),
        anexoPromise: null, boletosDaPlacaAtual: [], pdfsAutoDaPlacaAtual: [], aviso: null,
        porVeiculo: Object.assign({}, porVeiculo), parado: false, geral: true,
        iniciadoEm: prog.iniciado || new Date().toISOString(),
        resumo: Object.assign({pendencias: []}, prog.resumo || {})
    };
    detranExec.resumo.pendencias = (prog.resumo && prog.resumo.pendencias) ? prog.resumo.pendencias.slice() : [];
    // PDFs e boletos baixados antes da interrupção não sobrevivem (o arquivo
    // fica só na memória da aba) - vira pendência de anexar manualmente, sem
    // duplicar nada.
    detranExec.novas.filter(n => n.id && !n.anexado && n.pdfErro && !n.erro).forEach(n => {
        detranPendencia(`${meEsc(n.placa)} / ${meEsc(n.registro.numero_auto)}: PDF não anexado automaticamente (a consulta foi interrompida antes) - anexe manualmente pelo clipe.`);
    });
    detranExec.boletos.filter(b => !b.anexado && b.pdfErro).forEach(b => {
        detranPendencia(`${meEsc(b.placa)} / ${meEsc(b.numeroAuto)}: boleto não anexado automaticamente (a consulta foi interrompida antes) - anexe manualmente pelo ícone de boleto.`);
    });
    detranExec.pdfsAuto.filter(p => !p.anexado && p.pdfErro).forEach(p => {
        detranPendencia(`${meEsc(p.placa)} / ${meEsc(p.numeroAuto)}: PDF da infração já cadastrada não anexado automaticamente (a consulta foi interrompida antes) - anexe manualmente pelo clipe.`);
    });

    mostrarModal(detranModal());
    const totalOriginal = prog.fila.length;
    detranLog(`Consulta retomada: ${pendentes.length} de ${totalOriginal} placa(s) restante(s)${pendentes.length ? ' (' + pendentes.map(v => meEsc(v.placa)).join(', ') + ')' : ''}.`, 'text-primary');

    if(pendentes.length){
        detranIniciarVeiculo();
        detranArmarAvisoPonte();
    } else {
        detranLog('Todas as placas já tinham sido consultadas - seguindo para anexos/e-mails pendentes, se houver.');
        detranDepoisDaFrota();
    }
}

// "Reiniciar consulta": descarta o progresso salvo (não apaga nada já
// gravado no sistema - multas, códigos, anexos e e-mails continuam como
// estão) e consulta a frota inteira de novo, do zero. Pede confirmação.
async function detranReiniciarConsulta(){
    if(!confirm('Reiniciar a consulta: todos os veículos ativos com Renavam serão consultados de novo no DETRAN, do início (inclusive os que já tinham dado "veículo de outra UF").\n\nOs dados já gravados (multas, códigos de barras, documentos anexados e e-mails enviados) NÃO são apagados - só o controle de quais placas já foram consultadas é descartado.\n\nContinuar?')) return;
    detranProgressoLimpar();
    await detranStatusResetarTodosAtivos();
    consultarDetran();
}

function detranIniciarVeiculo(){
    const x = detranExec;
    const v = x.fila[x.atual];
    x.id = x.base + '-' + x.atual;
    x.fase = 'consultando';
    x.dadosRecebidos = false;
    detranLog(`${meEsc(v.placa)}: consultando no DETRAN (Renavam ${meEsc(v.renavam)})...`);
    detranPingar();
}

function detranVeiculoComErro(texto){
    const x = detranExec;
    if(!x || ['fim', 'erro'].includes(x.fase)) return;
    const v = x.fila[x.atual];
    if(x.porVeiculo[v.placa] && detranVeiculoConcluido(x.porVeiculo[v.placa]) && x.fase !== 'consultando') return;
    const tipoErro = detranClassificarErro(texto);
    x.porVeiculo[v.placa] = {erro: texto, tipoErro};
    detranStatusGravar(v.id, tipoErro, texto);
    if(tipoErro === 'outra_uf'){
        // Pedido do Sérgio 2026-12-18: não interrompe a consulta geral, não
        // tenta de novo esta placa (detranVeiculoConcluido trata 'outra_uf'
        // como concluído) e entra destacado nas pendências, para consultar no
        // DETRAN do estado correspondente.
        detranPendencia(`🏳️ <b>${meEsc(v.placa)}: veículo de outra UF</b> - ${meEsc(texto)} Não será tentado de novo no DETRAN/SC; consulte no DETRAN do estado correspondente.`);
        detranLog(`${meEsc(v.placa)}: veículo de outra UF - pulando para a próxima placa.`, 'text-warning');
    } else if(tipoErro === 'limite' && x.geral){
        // Pedido do Sérgio 2026-12-18: quando o DETRAN acusa limite de
        // consultas atingido, não adianta insistir nas próximas placas (só
        // piora o bloqueio) - para a consulta inteira aqui (como o botão
        // "Parar"), com o progresso já salvo (detranProgressoSalvar roda logo
        // abaixo, em detranProximoVeiculo, antes de checar x.parado). Esta
        // placa fica pendente (erro "retentável") e "Continuar consulta"
        // tenta ela de novo primeiro, mais tarde.
        x.parado = true;
        detranPendencia(`⛔ <b>Limite de consultas do DETRAN atingido</b> (em ${meEsc(v.placa)}) - consulta interrompida para não piorar o bloqueio. Use "Continuar consulta" mais tarde para retomar de onde parou.`);
        detranLog(`${meEsc(v.placa)}: limite de consultas do DETRAN atingido - interrompendo a consulta inteira (retome depois em "Continuar consulta").`, 'text-danger');
    } else {
        detranPendencia(`${meEsc(v.placa)}: ${meEsc(texto)}`);
        detranLog(`${meEsc(v.placa)}: ${meEsc(texto)}`, 'text-danger');
    }
    detranProximoVeiculo();
}

function detranProximoVeiculo(){
    const x = detranExec;
    detranLimparTimers();
    detranAnexarAgoraSePossivel();   // roda em paralelo com a próxima placa (não espera)
    detranProgressoSalvar();
    if(!x.parado && x.atual + 1 < x.fila.length){
        x.atual++;
        // Pausa a cada DETRAN_TAMANHO_LOTE placas (só na consulta "todos" -
        // geral), pra não martelar o DETRAN sem parar.
        if(x.geral && DETRAN_TAMANHO_LOTE > 0 && x.atual % DETRAN_TAMANHO_LOTE === 0){
            x.fase = 'pausado-lote';
            const seg = Math.round(DETRAN_PAUSA_ENTRE_LOTES_MS / 1000);
            detranLog(`Pausa de ${seg}s a cada ${DETRAN_TAMANHO_LOTE} placas (reduz o risco do DETRAN limitar consultas seguidas)...`, 'text-muted');
            detranDesenhar();
            x.timerLote = setTimeout(() => {
                if(x !== detranExec) return;
                if(x.parado){ detranEnviar({tipo: 'encerrar'}); detranDepoisDaFrota(); return; }
                detranIniciarVeiculo();
            }, DETRAN_PAUSA_ENTRE_LOTES_MS);
            return;
        }
        detranIniciarVeiculo();
        return;
    }
    detranEnviar({tipo: 'encerrar'});
    detranDepoisDaFrota();
}

// ====================================================================== processamento de cada placa
async function detranProcessarDados(d){

    const x = detranExec;
    if(x.dadosRecebidos) return;   // não processa duas vezes
    x.dadosRecebidos = true;
    clearTimeout(x.timerVeiculo);
    const veiculo = x.fila[x.atual];
    const placa = veiculo.placa;

    if(detranNormAuto(d.placa) !== detranNormAuto(placa)){
        detranVeiculoComErro(`o DETRAN devolveu a placa ${d.placa}, diferente da consultada - nada gravado`);
        return;
    }

    const infracoes = d.infracoes || [];
    const debitos = d.debitos || [];
    const pv = {encontradas: infracoes.length, boletos: debitos.filter(b => detranDigitos(b.linhaDigitavel)).length, novas: 0, codigos: 0};
    x.porVeiculo[placa] = pv;
    x.resumo.encontradas += pv.encontradas;
    x.resumo.boletos += pv.boletos;
    detranLog(`${meEsc(placa)}: dossiê lido (gerado em ${meEsc(d.dataGeracao || '?')}) - ${infracoes.length} infração(ões) em aberto, ${debitos.length} débito(s).`);
    // Dossiê lido com sucesso para esta placa = "Consultado com sucesso" no
    // banco (independe de PDF/boleto ainda não terem sido baixados/anexados -
    // isso é tratado à parte, via pendências de anexo manual).
    detranStatusGravar(veiculo.id, 'sucesso', null);

    // Base atual do sistema (todas as multas, para não duplicar pelo número do auto).
    const {data: multas, error} = await supabaseClient.from('multas_terceiros').select('id, veiculo_id, numero_auto, registro_pg_detran, codigo_barras');
    if(error) throw new Error('não foi possível ler as multas do sistema: ' + error.message);

    const plano = detranPlanejar(veiculo.id, multas, {infracoes, debitos});

    if(plano.ignoradas.length) detranLog(`${meEsc(placa)}: ${plano.ignoradas.length} infração(ões) do histórico fora do sistema não cadastrada(s) por não estarem em aberto (${[...new Set(plano.ignoradas.map(i => String(i.status || '').trim()))].map(meEsc).join(', ')}).`, 'text-muted');
    plano.pagasOuAgendadas.forEach(p => detranLog(`${meEsc(placa)} / ${meEsc(p.multa.numero_auto)}: já está ${p.situacao === 'pago' ? 'PAGO' : 'AGENDADO'} no sistema - nada alterado.`, 'text-muted'));
    plano.jaComCodigo.forEach(p => detranLog(`${meEsc(placa)} / ${meEsc(p.multa.numero_auto)}: código de barras já estava gravado.`, 'text-muted'));
    plano.semBoleto.forEach(p => detranPendencia(`${meEsc(placa)} / ${meEsc(p.multa.numero_auto)}: débito sem linha digitável no DETRAN (boleto não disponível para emissão).`));
    plano.outroVeiculo.forEach(p => detranPendencia(`${meEsc(placa)}: o auto ${meEsc(p.inf.numeroAuto)} aparece no DETRAN desta placa, mas está cadastrado no sistema em outro veículo (multa #${p.multa.id}) - não foi duplicado. Confira.`));
    plano.debitosSemMulta.forEach(db => detranPendencia(`${meEsc(placa)}: débito no DETRAN sem multa correspondente - ${meEsc(db.descricaoClasse || db.idDebito)} – R$ ${meFmtValor(db.valorAtualizado)}${db.vencido ? ' <b class="text-danger">(vencido)</b>' : ''}. Não foi gravado.`));

    // 1) códigos de barras (e fila de boletos a baixar - 2026-12-18: todo
    // débito pendente que ganhou código novo/atualizado tem um boleto
    // novo/atualizado para baixar).
    const boletosDaPlaca = [];
    const detranEmpilharBoleto = (multaId, numeroAuto, debito) => {
        if(detranDigitos(debito?.linhaDigitavel)){
            // descricaoClasse precisa seguir até a ponte: é o único campo do
            // débito que aparece como texto visível perto do botão "Baixar
            // Boleto" na tela do DETRAN (a linha digitável e o idDebito não
            // aparecem) - sem ele, a ponte não consegue achar o botão certo
            // quando o dossiê tem mais de um débito em aberto (2026-12-18).
            boletosDaPlaca.push({multaId, placa, numeroAuto, idDebito: debito.idDebito, linhaDigitavel: debito.linhaDigitavel, descricaoClasse: debito.descricaoClasse, pdf: null, pdfErro: null, anexado: false});
        }
    };
    for(const c of plano.codigos){
        const {error: e} = await supabaseClient.from('multas_terceiros').update({codigo_barras: c.codigo}).eq('id', c.multa.id);
        if(e){
            detranPendencia(`${meEsc(placa)} / ${meEsc(c.multa.numero_auto)}: não foi possível gravar o código de barras (${meEsc(e.message)}).`);
        } else {
            x.resumo.codigos++; pv.codigos++;
            detranLog(`${meEsc(placa)} / ${meEsc(c.multa.numero_auto)}: código de barras ${c.anterior ? 'atualizado (boleto novo)' : 'inserido'} - ícone vermelho.`, 'text-success');
            detranEmpilharBoleto(c.multa.id, c.multa.numero_auto, c.debito);
        }
    }
    // Backfill: multa com código já certo, mas sem boleto anexado ainda (ex.:
    // primeira consulta depois desta funcionalidade existir).
    plano.jaComCodigo.forEach(p => {
        if(!detranMultaTemBoletoAnexado(p.multa.id)) detranEmpilharBoleto(p.multa.id, p.multa.numero_auto, p.debito);
    });

    // Backfill: infração já cadastrada (achada de novo no DETRAN) mas ainda
    // sem o PDF da infração anexado - normalmente porque uma consulta anterior
    // foi interrompida antes do passo de anexar (2026-12-18).
    const pdfsAutoDaPlaca = [];
    plano.paraVerificarPdfAuto.forEach(p => {
        if(!detranMultaTemPdfAutoAnexado(p.multa.id)){
            pdfsAutoDaPlaca.push({multaId: p.multa.id, placa, numeroAuto: p.multa.numero_auto, pdf: null, pdfErro: null, anexado: false});
        }
    });
    x.pdfsAuto = x.pdfsAuto || [];
    x.pdfsAuto.push(...pdfsAutoDaPlaca);
    x.pdfsAutoDaPlacaAtual = pdfsAutoDaPlaca;

    // 2) infrações novas
    const hoje = meDataLocalIso();
    const novasDaPlaca = [];
    for(const n of plano.novas){
        const registro = detranRegistroNovaMulta(veiculo.id, n, hoje);
        const item = {registro, placa, numeroAuto: n.inf.numeroAuto, id: null, semEmail: detranEhNaoIdentificacao(registro.descricao)};
        x.novas.push(item);
        // Confere de novo no banco logo antes de inserir (outra aba/usuário).
        const {data: ja} = await supabaseClient.from('multas_terceiros').select('id, numero_auto');
        const existente = (ja || []).find(m => detranNormAuto(m.numero_auto) === detranNormAuto(registro.numero_auto));
        if(existente){
            item.erro = 'já cadastrada (#' + existente.id + ')';
            detranPendencia(`${meEsc(placa)}: auto ${meEsc(registro.numero_auto)} já estava cadastrado (multa #${existente.id}) - não foi duplicado.`);
            continue;
        }
        const {data: ins, error: e} = await detranInserirMulta(registro);
        if(e){
            item.erro = e.message;
            detranPendencia(`${meEsc(placa)}: não foi possível cadastrar ${meEsc(registro.numero_auto)} (${meEsc(e.message)}).`);
            continue;
        }
        item.id = ins.id;
        novasDaPlaca.push(item);
        x.resumo.novas++; pv.novas++;
        if(registro.codigo_barras){ x.resumo.codigos++; pv.codigos++; }
        detranEmpilharBoleto(ins.id, registro.numero_auto, n.debito);
        detranLog(`${meEsc(placa)}: infração nova ${meEsc(registro.numero_auto)} cadastrada (multa #${ins.id})${registro.codigo_barras ? ' com código de barras' : ''}${detranEhDnit(registro.orgao_autuador) ? ' - órgão 300 (DNIT)' : ''}${item.semEmail ? ' - multa por não identificação do infrator: e-mail NÃO será enviado (regra)' : ''}.`, 'text-success');
        if(!registro.data_limite_defesa) detranPendencia(`${meEsc(placa)} / ${meEsc(registro.numero_auto)}: o DETRAN não informou a data limite de defesa/indicação.`);
    }

    if(pv.codigos || pv.novas) await carregar();

    x.boletos.push(...boletosDaPlaca);
    // Guardado em x (não numa variável local) porque quem decide seguir para
    // os boletos pode ser chamado depois, de outra função (pdfs-fim do PDF da
    // infração, ou o timeout dele) - não dá para passar por parâmetro.
    x.boletosDaPlacaAtual = boletosDaPlaca;

    // 3) PDFs das novas desta placa (enquanto o dossiê dela está aberto) +
    // backfill do PDF de infrações já cadastradas sem anexo (mesmo pedido
    // "baixar" - a ponte não distingue nova de já existente, só baixa pelo
    // número do auto).
    const autosParaBaixar = novasDaPlaca.map(n => n.numeroAuto).concat(pdfsAutoDaPlaca.map(p => p.numeroAuto));
    if(autosParaBaixar.length === 0){
        detranIniciarBoletosOuProximo();
        return;
    }
    x.fase = 'baixando';
    detranLog(`${meEsc(placa)}: baixando ${autosParaBaixar.length} PDF(s) de infração${pdfsAutoDaPlaca.length ? ` (incl. ${pdfsAutoDaPlaca.length} já cadastrada(s) sem PDF)` : ''}...`);
    detranEnviar({tipo: 'baixar', autos: autosParaBaixar});
    clearTimeout(x.timerPdfs);
    x.timerPdfs = setTimeout(() => {
        if(x !== detranExec || x.fase !== 'baixando') return;
        novasDaPlaca.filter(n => !n.pdf && !n.pdfErro).forEach(n => {
            n.pdfErro = 'tempo esgotado';
            detranPendencia(`${meEsc(placa)} / ${meEsc(n.registro.numero_auto)}: o PDF não chegou do DETRAN (tempo esgotado). Anexe manualmente pelo clipe.`);
        });
        pdfsAutoDaPlaca.filter(p => !p.pdf && !p.pdfErro).forEach(p => {
            p.pdfErro = 'tempo esgotado';
            detranPendencia(`${meEsc(placa)} / ${meEsc(p.numeroAuto)}: o PDF da infração já cadastrada não chegou do DETRAN (tempo esgotado). Anexe manualmente pelo clipe.`);
        });
        detranIniciarBoletosOuProximo();
    }, detranTimeoutPdfMs(autosParaBaixar.length));
}

// Depois de resolvidas as infrações novas (cadastro + PDF do auto) da placa
// atual, baixa os boletos pendentes dela (se houver, em x.boletosDaPlacaAtual)
// antes de seguir para a próxima placa - ainda com o dossiê desta aberto na
// aba do DETRAN.
function detranIniciarBoletosOuProximo(){
    const x = detranExec;
    const pendentes = (x.boletosDaPlacaAtual || []).filter(b => !b.pdf && !b.pdfErro);
    x.boletosDaPlacaAtual = pendentes;
    if(pendentes.length === 0){
        detranProximoVeiculo();
        return;
    }
    x.fase = 'baixando-boleto';
    detranLog(`${meEsc(pendentes[0].placa)}: baixando ${pendentes.length} boleto(s)...`);
    detranEnviar({tipo: 'baixar-boletos', debitos: pendentes.map(b => ({idDebito: b.idDebito, linhaDigitavel: b.linhaDigitavel, descricaoClasse: b.descricaoClasse}))});
    clearTimeout(x.timerBoletos);
    x.timerBoletos = setTimeout(() => {
        if(x !== detranExec || x.fase !== 'baixando-boleto') return;
        pendentes.filter(b => !b.pdf && !b.pdfErro).forEach(b => {
            b.pdfErro = 'tempo esgotado';
            detranPendencia(`${meEsc(b.placa)} / ${meEsc(b.numeroAuto)}: o boleto não chegou do DETRAN (tempo esgotado). Anexe manualmente pelo ícone de boleto.`);
        });
        detranProximoVeiculo();
    }, detranTimeoutBoletoMs(pendentes.length));
}

// Quanto esperar (ms) pelo(s) boleto(s) de uma placa antes de desistir e
// marcar "tempo esgotado" (2026-12-18). O botão "Baixar Boleto" já fica
// visível na mesma tela do dossiê (sem precisar abrir "Histórico de
// infrações" e folhear páginas, como o PDF da infração às vezes precisa),
// por isso a folga por boleto é menor que a do PDF (detranTimeoutPdfMs).
function detranTimeoutBoletoMs(qtdBoletos){
    return 20000 + 30000 * qtdBoletos;
}

// A multa já tem algum documento tipo "boleto" anexado (multas_terceiros_anexos)?
function detranMultaTemBoletoAnexado(multaId){
    const lista = (typeof anexosPorMulta !== 'undefined' && anexosPorMulta.get(multaId)) || [];
    return lista.some(a => a.tipo === 'boleto');
}

// A multa já tem o PDF da infração (tipo "auto") anexado? (2026-12-18, mesmo
// padrão de detranMultaTemBoletoAnexado - usado para rebaixar de novo o PDF de
// uma infração que já estava cadastrada antes desta consulta, mas cuja
// consulta anterior foi interrompida antes do anexo - ver detranPlanejar/
// plano.paraVerificarPdfAuto.)
function detranMultaTemPdfAutoAnexado(multaId){
    const lista = (typeof anexosPorMulta !== 'undefined' && anexosPorMulta.get(multaId)) || [];
    return lista.some(a => a.tipo === 'auto');
}

// Quanto esperar (ms) pelo(s) PDF(s) de uma placa antes de desistir e marcar
// "tempo esgotado" (2026-12-17, depois de ver isso acontecer em produção com
// autos que só existem no "Histórico de infrações" da ponte - esse caminho
// abre o histórico, folheia até 25 páginas e ainda tenta clicar em Baixar até
// 3 vezes, o que sozinho já pode passar de 70s quando o DETRAN está lento; o
// valor antigo (30s + 50s por infração, ou seja 80s para 1 infração) deixava
// pouca margem e vinha estourando). Cada infração nova é baixada em sequência
// pela ponte, por isso o orçamento cresce por infração.
function detranTimeoutPdfMs(qtdNovas){
    return 20000 + 100000 * qtdNovas;
}

async function detranInserirMulta(registro){
    let reg = registro;
    for(let i = 0; i < 4; i++){
        const r = await supabaseClient.from('multas_terceiros').insert(reg).select('id').single();
        const m = r.error && String(r.error.message).match(/character varying\((\d+)\)/);
        if(!m) return r;
        reg = detranCortarRegistro(reg, Number(m[1]));
    }
    return supabaseClient.from('multas_terceiros').insert(reg).select('id').single();
}

function detranReceberPdf(d){
    const x = detranExec;
    const item = x.novas.find(n => n.id && detranNormAuto(n.numeroAuto) === detranNormAuto(d.numeroAuto));
    if(item){
        if(!d.ok || !d.buffer){
            item.pdfErro = d.erro || 'PDF não encontrado';
            detranPendencia(`${meEsc(item.placa)} / ${meEsc(item.registro.numero_auto)}: não foi possível baixar o PDF da infração no DETRAN (${meEsc(item.pdfErro)}). Anexe manualmente pelo clipe.`);
            detranDesenhar();
            return;
        }
        const cab = new Uint8Array(d.buffer.slice(0, 5));
        if(!arquivoEhPdf(cab)){
            item.pdfErro = 'o arquivo recebido não é PDF';
            detranPendencia(`${meEsc(item.placa)} / ${meEsc(item.registro.numero_auto)}: o DETRAN não devolveu um PDF válido.`);
            detranDesenhar();
            return;
        }
        const nome = d.nome || `ait_${item.placa}_${detranNormAuto(d.numeroAuto)}.pdf`;
        item.pdf = new File([d.buffer], nome, {type: 'application/pdf'});
        detranLog(`${meEsc(item.placa)} / ${meEsc(item.registro.numero_auto)}: PDF recebido (${fmtTamanho(item.pdf.size)}).`);
        return;
    }
    // Backfill: PDF de uma infração que já estava cadastrada (não é novidade
    // desta consulta) - ver plano.paraVerificarPdfAuto / x.pdfsAutoDaPlacaAtual.
    const existente = (x.pdfsAutoDaPlacaAtual || []).find(p => !p.pdf && !p.pdfErro && detranNormAuto(p.numeroAuto) === detranNormAuto(d.numeroAuto));
    if(!existente) return;
    if(!d.ok || !d.buffer){
        existente.pdfErro = d.erro || 'PDF não encontrado';
        detranPendencia(`${meEsc(existente.placa)} / ${meEsc(existente.numeroAuto)}: não foi possível baixar o PDF da infração já cadastrada no DETRAN (${meEsc(existente.pdfErro)}). Anexe manualmente pelo clipe.`);
        detranDesenhar();
        return;
    }
    const cab2 = new Uint8Array(d.buffer.slice(0, 5));
    if(!arquivoEhPdf(cab2)){
        existente.pdfErro = 'o arquivo recebido não é PDF';
        detranPendencia(`${meEsc(existente.placa)} / ${meEsc(existente.numeroAuto)}: o DETRAN não devolveu um PDF válido.`);
        detranDesenhar();
        return;
    }
    const nome2 = d.nome || `ait_${existente.placa}_${detranNormAuto(d.numeroAuto)}.pdf`;
    existente.pdf = new File([d.buffer], nome2, {type: 'application/pdf'});
    detranLog(`${meEsc(existente.placa)} / ${meEsc(existente.numeroAuto)}: PDF da infração já cadastrada recebido (${fmtTamanho(existente.pdf.size)}).`);
}

function detranReceberBoleto(d){
    const x = detranExec;
    const item = (x.boletosDaPlacaAtual || []).find(b =>
        (d.idDebito && b.idDebito === d.idDebito) ||
        (d.linhaDigitavel && detranDigitos(b.linhaDigitavel) === detranDigitos(d.linhaDigitavel)));
    if(!item) return;
    if(!d.ok || !d.buffer){
        item.pdfErro = d.erro || 'boleto não encontrado';
        detranPendencia(`${meEsc(item.placa)} / ${meEsc(item.numeroAuto)}: não foi possível baixar o boleto no DETRAN (${meEsc(item.pdfErro)}). Anexe manualmente pelo ícone de boleto.`);
        detranDesenhar();
        return;
    }
    const cab = new Uint8Array(d.buffer.slice(0, 5));
    if(!arquivoEhPdf(cab)){
        item.pdfErro = 'o arquivo recebido não é PDF';
        detranPendencia(`${meEsc(item.placa)} / ${meEsc(item.numeroAuto)}: o DETRAN não devolveu um boleto em PDF válido.`);
        detranDesenhar();
        return;
    }
    const nome = d.nome || `boleto_${item.placa}_${detranNormAuto(item.numeroAuto)}.pdf`;
    item.pdf = new File([d.buffer], nome, {type: 'application/pdf'});
    detranLog(`${meEsc(item.placa)} / ${meEsc(item.numeroAuto)}: boleto recebido (${fmtTamanho(item.pdf.size)}).`);
}

// ====================================================================== depois de todas as placas
// Com o anexo por placa (detranAnexarAgoraSePossivel, chamado a cada placa
// concluída), quando chega aqui o normal é já estar tudo anexado - isto é
// só a rede de segurança: pega o que sobrou (ex.: a última placa, ou toda a
// consulta se nunca houve um token Google válido durante o percurso).
async function detranDepoisDaFrota(){
    const x = detranExec;
    x.aviso = null;
    detranRegistrarResumo();
    const comPdf = x.novas.filter(n => n.id && n.pdf && !n.anexado);
    const comPdfBackfill = (x.pdfsAuto || []).filter(p => p.pdf && !p.anexado);
    const comBoleto = (x.boletos || []).filter(b => b.pdf && !b.anexado);
    const total = comPdf.length + comPdfBackfill.length + comBoleto.length;
    if(total && googleToken && googleToken.expira_em > Date.now() + 60000){
        await detranAnexarPdfs();
    } else if(total){
        x.fase = 'aguardando-anexo';
        const partes = [comPdf.length + comPdfBackfill.length ? `${comPdf.length + comPdfBackfill.length} PDF(s) de infração` : '', comBoleto.length ? `${comBoleto.length} boleto(s)` : ''].filter(Boolean).join(' e ');
        x.aviso = {tipo: 'info', html: `Consulta no DETRAN terminada. Para anexar ${partes} é preciso entrar na conta Google da Alugar (alugarveiculos@gmail.com). Clique no botão azul abaixo.`};
        detranDesenhar();
    } else {
        detranPassarParaEmails();
    }
}

// Anexa os PDFs (clipe) e os boletos (ícone de boleto) baixados - Drive +
// multas_terceiros_anexos (tipos 'auto' e 'boleto'). Chamado no fim de toda a
// fila (ou "Parar"), ou pelo botão azul "Conectar Google e anexar os PDFs" -
// é a rede de segurança para o que o anexo por placa (detranAnexarAgoraSePossivel)
// não conseguiu fazer sozinho (sem token Google válido durante a consulta).
async function detranAnexarPdfs(){
    const x = detranExec;
    try {
        await obterTokenGoogle();   // primeiro passo, ainda dentro do clique
    } catch(e){
        x.aviso = {tipo: 'danger', html: 'Não foi possível entrar no Google: ' + meEsc(e.message)};
        detranDesenhar();
        return;
    }
    x.fase = 'anexando';
    x.aviso = null;
    detranDesenhar();
    await detranAnexarPendentes(x);
    detranPassarParaEmails();
}

// Infração nova que ainda precisa do e-mail (não enviado e fora da regra de não identificação).
function detranEmailPendente(n){
    return !!n.id && !n.emailEnviado && !n.semEmail && !(emailsPorMulta.get(n.id) || []).length;
}

function detranPassarParaEmails(){
    const x = detranExec;
    const pendentes = x.novas.filter(detranEmailPendente);
    if(pendentes.length === 0){
        detranFinalizar();
        return;
    }
    x.fase = 'aguardando-email';
    const nic = x.novas.filter(n => n.id && n.semEmail).length;
    x.aviso = {tipo: 'info', html: `${nic ? nic + ' multa(s) por não identificação do infrator cadastrada(s) sem e-mail (regra). ' : ''}${pendentes.length} infração(ões) nova(s) aguardando e-mail. Clique em <b>Preparar e-mail</b>: abre, uma de cada vez, a janela de e-mail já existente (destinatário = e-mail do proprietário cadastrado do veículo, PDF + requerimento anexados). Confira e clique em <b>ENVIAR E-MAIL</b> em cada uma.`};
    detranRegistrarResumo();
    detranDesenhar();
}

// Abre, uma por vez, a janela de e-mail de cada infração nova.
function detranIniciarEmails(){
    const x = detranExec;
    x.filaEmails = x.novas.filter(detranEmailPendente).map(n => n.id);
    detranProximoEmail();
}

function detranAbrirEmail(multaId){
    const x = detranExec;
    const item = x.novas.find(n => n.id === multaId);
    if(item && item.semEmail){
        alert('Multa por NÃO IDENTIFICAÇÃO DO INFRATOR: pela regra da consulta DETRAN, o e-mail com a infração e o requerimento não é enviado.');
        return;
    }
    if((emailsPorMulta.get(multaId) || []).length){
        alert('O e-mail desta multa já foi enviado (veja o histórico no envelope verde). Não será enviado de novo.');
        return;
    }
    x.filaEmails = [multaId];
    detranProximoEmail();
}

function detranProximoEmail(){
    const x = detranExec;
    const id = (x.filaEmails || []).shift();
    const elDetran = document.getElementById('modalConsultaDetran');
    if(id == null){
        mostrarModal(elDetran);
        detranVerificarEmails();
        return;
    }
    const m = multaPorId(id);
    if(!m || (emailsPorMulta.get(id) || []).length){ detranProximoEmail(); return; }
    const tipo = detranEhDnit(m.orgao_autuador) ? 'dnit' : 'infracao';
    const abrir = () => {
        prepararEmail([id], undefined, {[id]: tipo});
        const elEmail = document.getElementById('modalEmailMulta');
        if(!elEmail){ detranProximoEmail(); return; }
        elEmail.addEventListener('hidden.bs.modal', async () => {
            // registrarEnvio fecha a janela antes de recarregar o histórico:
            // relê aqui para saber se o Gmail confirmou o envio.
            await new Promise(r => setTimeout(r, 800));
            try { await carregarDadosAnexosEmails(); } catch(e){}
            detranVerificarEmails(false);
            detranProximoEmail();
        }, {once: true});
    };
    if(elDetran && elDetran.classList.contains('show')){
        elDetran.addEventListener('hidden.bs.modal', abrir, {once: true});
        esconderModal(elDetran);
    } else {
        abrir();
    }
}

// Conta os e-mails enviados (registrados pela função já existente, só depois
// da confirmação do Gmail).
function detranVerificarEmails(redesenhar){
    const x = detranExec;
    let novoEnvio = false;
    x.novas.forEach(n => {
        if(!n.id || n.emailEnviado) return;
        const envios = emailsPorMulta.get(n.id) || [];
        if(envios.length){
            n.emailEnviado = envios[0].enviado_em;
            x.resumo.emails++;
            novoEnvio = true;
            detranLog(`${meEsc(n.placa)} / ${meEsc(n.registro.numero_auto)}: e-mail enviado em ${meEsc(detranHoraBr(new Date(envios[0].enviado_em)))} (Data Email gravada).`, 'text-success');
        }
    });
    if(novoEnvio) detranProgressoSalvar();
    const faltam = x.novas.filter(n => n.id && !n.emailEnviado && !n.semEmail);
    if(faltam.length === 0){
        detranFinalizar();
    } else if(redesenhar !== false){
        x.fase = 'aguardando-email';
        detranRegistrarResumo();
        detranDesenhar();
    }
}

function detranRegistrarResumo(){
    const x = detranExec;
    x.resumo.em = x.resumo.em || new Date().toISOString();
    const salvar = chave => {
        try { localStorage.setItem('alugarDetranTerceirosUltima:' + chave, JSON.stringify({em: x.resumo.em, resumo: Object.assign({}, x.resumo, {pendencias: x.resumo.pendencias.length})})); } catch(e){}
    };
    Object.keys(x.porVeiculo).forEach(salvar);
    if(x.geral) salvar('*');
    detranAtualizarBotao();
}

function detranFinalizar(){
    const x = detranExec;
    detranLimparTimers();
    x.fase = 'fim';
    const totalFrota = (x.filaOriginal || x.fila).length;
    x.novas.filter(n => n.id && !n.emailEnviado && !n.semEmail).forEach(n => {
        detranPendencia(`${meEsc(n.placa)} / ${meEsc(n.registro.numero_auto)}: e-mail ainda não enviado (use o envelope na linha da multa #${n.id}).`);
    });
    if(x.geral && Object.values(x.porVeiculo).filter(detranVeiculoConcluido).length < totalFrota){
        const faltam = totalFrota - Object.values(x.porVeiculo).filter(detranVeiculoConcluido).length;
        detranPendencia(`Consulta incompleta: ${faltam} placa(s) ainda não consultada(s) com sucesso (erro, tempo esgotado ou não tentada). Use "Continuar consulta" para retomar.`);
    }
    detranRegistrarResumo();
    detranProgressoSalvar();
    detranSalvarUltimoRelatorio();
    if(x.geral && detranProgressoNadaPendente(detranProgressoLer())) detranProgressoLimpar();
    x.aviso = {tipo: 'success', html: 'Consulta concluída. Nenhum pagamento foi feito; multas PAGO/AGENDADO não foram alteradas.'};
    detranLog('Consulta finalizada.');
    detranEnviar({tipo: 'encerrar'});
}

// Exporta as funções puras para os testes em Node (no navegador não faz nada).
if(typeof module !== 'undefined' && module.exports){
    module.exports = {detranNormAuto, detranDigitos, detranOrgaoDaInfracao, detranCodigoInfracao, detranEhDnit, detranDebitoDoAuto,
        detranSituacaoPg, detranPlanejar, detranRegistroNovaMulta, detranAssuntoComDnit, detranPlacaLiberada, detranSepararFrota, detranCortarRegistro, detranEhNaoIdentificacao,
        detranProgressoNadaPendente, detranMontarHtmlRelatorio, detranTimeoutPdfMs, detranTimeoutBoletoMs};
}
