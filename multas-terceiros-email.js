// Multas – Carros de Terceiros: anexos em PDF (auto de infração / requerimento
// de indicação do condutor) e envio de e-mail para o PROPRIETÁRIO cadastrado
// do veículo de terceiro (clone de multas-email.js; na frota própria o
// destinatário é a empresa cliente responsável pelo veículo na data da
// infração, aqui é sempre o dono do veículo, sem depender de data/contrato).
//
// ANEXOS x ENVIO - duas contas Google, dois mecanismos diferentes (2026-12,
// reforçado 2026-12-23 por exigência de segurança):
// - Anexos (Google Drive): continua na conta alugarveiculos@gmail.com -
//   é onde já estão guardados todos os PDFs (auto de infração/boleto) já
//   anexados até aqui. Variáveis/funções: googleToken, googleTokenClient,
//   obterTokenGoogle(), googleFetch() (mantidos com o mesmo nome de sempre -
//   inclusive multas-terceiros-detran.js já depende desses nomes para anexar
//   PDF automaticamente após a consulta no DETRAN). Continua OAuth direto do
//   navegador - o token de acesso do Drive é de leitura/escrita só nos
//   arquivos que o próprio sistema criou (escopo drive.file) e não envia nada.
// - Envio (Gmail, conta mgrupo.adm@gmail.com): NÃO usa mais OAuth no
//   navegador. O Refresh Token e o Access Token do Google ficam exclusivamente
//   no servidor (tabela google_oauth_tokens + Edge Function do Supabase) e
//   nunca chegam ao navegador. O envio é feito chamando a Edge Function
//   "enviar-email-multas-terceiros", que: valida a sessão do funcionário
//   (sessaoToken, gerado no login - ver auth.js/criar_sessao), confere se ele
//   tem acesso à rotina "multas_terceiros" e a permissão especial
//   "enviar_email_multas_terceiros" (ou é administrador), troca o refresh
//   token por um access token novo e manda o e-mail pela Gmail API - tudo
//   dentro do servidor. Cada envio (sucesso ou falha) é registrado com
//   usuário + data/hora (tabela emails_enviados_log). Isso é só desta aba: a
//   aba "Multas" (frota própria, multas-email.js) é outro arquivo/outra
//   página, com seu próprio estado, e não é afetada por nada disso.
//
// SEGURANÇA - por que é assim:
// O site é estático (GitHub Pages) e a chave do Supabase é pública, então
// nada secreto pode ficar no código nem ser acessível pelo navegador.
// - Envio: o funcionário NÃO precisa logar no Google nem confirmar a conta a
//   cada envio - só precisa estar logado no sistema (o mesmo usuário/senha de
//   sempre) e ter permissão liberada. O Access Token e o Refresh Token do
//   Google ficam só no servidor; o navegador nunca os recebe. Um
//   administrador pode revogar a permissão de envio de um funcionário a
//   qualquer momento (tabela permissoes_especiais).
// - PDFs: Google Drive da própria conta alugarveiculos@gmail.com, escopo
//   drive.file (o sistema só enxerga os arquivos que ele mesmo criou). Os
//   arquivos ficam privados, atrás do login Google. No Supabase ficam só os
//   metadados (tabela multas_terceiros_anexos) e o histórico (multas_terceiros_emails).
// - O e-mail só é registrado como enviado DEPOIS que o Gmail devolve o id da
//   mensagem; o registro + Data Email são gravados juntos (função
//   registrar_email_multas_terceiros, numa transação só).
//
// Configuração (uma vez, só para os anexos/Drive): criar um "ID do cliente
// OAuth" (Aplicativo da Web) no Google Cloud Console, com origem
// https://sergiolopesaguiar.github.io, APIs Gmail e Drive ativadas, e colar o
// ID abaixo. O envio (Gmail) não usa mais ID de cliente OAuth no navegador.

const GOOGLE_CLIENT_ID = '484919012594-e21u9s65pe3e49g27h0ni6o56rhrkbok.apps.googleusercontent.com';   // projeto Google Cloud "alugar-sistema-multas" - usado para o Google Drive (anexos, conta alugarveiculos@gmail.com)

const EMAIL_ANEXOS = 'alugarveiculos@gmail.com';   // conta do Google Drive (onde ficam os PDFs já anexados)
const EMAIL_REMETENTE = 'mgrupo.adm@gmail.com';   // conta do Gmail (envio dos e-mails de infração)
const NOME_REMETENTE = 'Alugar Veículos';
const EMAIL_CC_PADRAO = 'mgrupo.adm@gmail.com';
const DIAS_ANTECEDENCIA_INDICACAO = 10;
const PASTA_DRIVE_MULTAS = 'Alugar Veículos - Multas (anexos do sistema)';
const LIMITE_ANEXOS_BYTES = 18 * 1024 * 1024;   // Gmail aceita até 25 MB; o envio em base64 aumenta ~33%

const GOOGLE_ESCOPOS = [
    'openid', 'email',
    'https://www.googleapis.com/auth/gmail.send',
    'https://www.googleapis.com/auth/drive.file'
].join(' ');

const TIPOS_ANEXO = {
    auto: 'Auto de infração',
    requerimento: 'Requerimento de indicação do condutor',
    outro: 'Outro documento',
    // Requerimentos por veículo (botões verdes ao lado do Renavam), anexados por multa.
    requerimento_infracao: 'Requerimento Infração',
    requerimento_dnit: 'Requerimento Infração DNIT',
    // Boleto do débito no DETRAN (ícone próprio ao lado do Código de Barras,
    // multas-boleto.js) - no máximo 1 por multa, sempre substituído.
    boleto: 'Boleto'
};

// ====================================================================== funções puras
// (sem DOM/rede - testadas isoladamente)

function meDataLocalIso(d){
    d = d || new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function meSomarDias(iso, dias){
    const [a, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(a, m - 1, d + dias));
    return dt.toISOString().slice(0, 10);
}

// Prazo para o proprietário devolver os documentos: 10 dias corridos antes da data
// limite OFICIAL para indicação do condutor (coluna data_limite_defesa).
// Nunca usa vencimento de pagamento.
function calcularPrazoIndicacao(dataLimiteIso){
    if(!dataLimiteIso) return null;
    return meSomarDias(dataLimiteIso, -DIAS_ANTECEDENCIA_INDICACAO);
}

function prazoJaPassou(prazoIso, hojeIso){
    return !!prazoIso && prazoIso < (hojeIso || meDataLocalIso());
}

function meFmtData(iso){
    if(!iso) return '';
    const [a, m, d] = iso.slice(0, 10).split('-');
    return `${d}/${m}/${a}`;
}

function meFmtValor(v){
    if(v == null || v === '' || isNaN(Number(v))) return 'não informado';
    return Number(v).toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2});
}

function meEsc(s){
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
}

// Separa uma lista de e-mails digitada (vírgula, ponto e vírgula, espaço ou
// quebra de linha), sem repetir.
function separarEmails(texto){
    const vistos = new Set();
    return String(texto || '')
        .split(/[\s,;]+/)
        .map(s => s.trim())
        .filter(Boolean)
        .filter(e => {
            const k = e.toLowerCase();
            if(vistos.has(k)) return false;
            vistos.add(k);
            return true;
        });
}

function emailValidoMe(e){
    return /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(e);
}

// Proprietário responsável pelo veículo de terceiro: aqui NÃO existe o
// conceito de cliente/contrato da frota própria - cada veículo de terceiro já
// tem um dono fixo, cadastrado em "Cadastrar veículo de terceiro"
// (proprietario_nome/proprietario_email, tabela veiculos_terceiros). Por isso
// a busca não depende de data nenhuma (ao contrário da frota própria, onde o
// cliente responsável podia mudar ao longo do tempo por causa de contratos).
// Mantém o mesmo formato de retorno {id, nome, emails} que o resto do arquivo
// (prepararEmail, registro.empresa_id/empresa_nome etc.) já espera, para não
// precisar mudar mais nada além desta função.
function empresaResponsavelNaData(vinculos, veiculoId){
    if(!veiculoId) return null;
    const v = (veiculosCache || []).find(x => Number(x.id) === Number(veiculoId));
    if(!v) return null;
    return {
        id: v.id,
        nome: v.proprietario_nome || '(proprietário sem nome)',
        emails: separarEmails(v.proprietario_email)
    };
}

function listaPorExtenso(itens){
    if(itens.length <= 1) return itens.join('');
    return itens.slice(0, -1).join(', ') + ' e ' + itens[itens.length - 1];
}

// Multa por NÃO IDENTIFICAÇÃO DO INFRATOR (NIC): regra do Sérgio (2026-12-22),
// exclusiva da aba Multas - Carros de Terceiros. Sem condutor a indicar, então
// o e-mail é só o auto de infração, sem requerimento, ficha de indicação,
// assinatura/cópia da carteira, prazo de devolução nem a regra dos 10 dias de
// antecedência. Reaproveita o detector já usado na consulta DETRAN
// (multas-terceiros-detran.js, função detranEhNaoIdentificacao - mesmo texto,
// "MULTA POR NÃO IDENTIF.DO INFRATOR" / "...IDENTIFICAÇÃO DO INFRATOR"), com
// um fallback local equivalente caso esse script não tenha carregado ainda.
// A descrição fica sempre em multa.observacao.
function ehInfracaoNaoIdentificacao(observacao){
    if(typeof detranEhNaoIdentificacao === 'function') return detranEhNaoIdentificacao(observacao);
    const t = String(observacao || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ');
    return /MULTA POR NAO IDENTIF/.test(t);
}

// itens: [{placa, infracao, valor, prazo, naoIdentificacao}] (prazo em ISO)
function montarAssuntoEmail(itens){
    const placas = [...new Set(itens.map(i => i.placa || 'sem placa'))];
    const infracoes = itens.map(i => i.infracao || 'sem número');
    const todasNIC = itens.length > 0 && itens.every(i => i.naoIdentificacao);
    if(itens.length === 1){
        return todasNIC
            ? `Multa por não identificação do infrator – Veículo ${placas[0]} – Infração ${infracoes[0]}`
            : `Indicação de condutor – Veículo ${placas[0]} – Infração ${infracoes[0]}`;
    }
    if(todasNIC){
        return `Multas por não identificação do infrator – Veículo${placas.length > 1 ? 's' : ''} ${placas.join(', ')} – Infrações ${infracoes.join(', ')}`;
    }
    return `Indicação de condutor – Veículo${placas.length > 1 ? 's' : ''} ${placas.join(', ')} – Infrações ${infracoes.join(', ')}`;
}

function montarTextoEmail(itens){
    const rodape = [
        'Solicitamos que o condutor preencha uma ficha por multa e assine com assinatura igual à da carteira de motorista.',
        'Enviar as impressões originais e a cópia da carteira de motorista.'
    ];

    const nic = itens.filter(i => i.naoIdentificacao);
    const normais = itens.filter(i => !i.naoIdentificacao);

    // Uma única multa por não identificação do infrator: texto fixo da regra.
    if(itens.length === 1 && nic.length === 1){
        const i = itens[0];
        return [
            'Olá!',
            '',
            'Segue em anexo o auto de infração do veículo por não identificação do infrator.',
            '',
            `Valor da multa: R$ ${meFmtValor(i.valor)}.`,
            '',
            'Atenciosamente,',
            'Alugar Veículos'
        ].join('\n');
    }

    // Uma única multa normal: texto de sempre (inalterado).
    if(itens.length === 1){
        const i = itens[0];
        return [
            'Olá!',
            '',
            'Seguem em anexo o auto de infração do veículo e o requerimento de indicação do condutor.',
            '',
            `Valor da multa: R$ ${meFmtValor(i.valor)}.`,
            '',
            ...rodape,
            '',
            `Enviar até o dia ${i.prazo ? meFmtData(i.prazo) : '[PRAZO NÃO DEFINIDO]'}.`,
            '',
            'Atenciosamente,',
            'Alugar Veículos'
        ].join('\n');
    }

    // Lote só com multas por não identificação do infrator.
    if(nic.length && normais.length === 0){
        const totalNic = nic.reduce((s, i) => s + (Number(i.valor) || 0), 0);
        const linhasNic = nic.map(i => `- Veículo ${i.placa || 'sem placa'} – Infração ${i.infracao || 'sem número'} – Valor: R$ ${meFmtValor(i.valor)}`);
        return [
            'Olá!',
            '',
            'Seguem em anexo os autos de infração dos veículos abaixo, por não identificação do infrator:',
            '',
            ...linhasNic,
            '',
            `Valor total das multas: R$ ${meFmtValor(Math.round(totalNic * 100) / 100)}.`,
            '',
            'Atenciosamente,',
            'Alugar Veículos'
        ].join('\n');
    }

    // Lote só com multas normais: texto de sempre (inalterado).
    if(nic.length === 0){
        const total = itens.reduce((s, i) => s + (Number(i.valor) || 0), 0);
        const linhas = itens.map(i =>
            `- Veículo ${i.placa || 'sem placa'} – Infração ${i.infracao || 'sem número'} – Valor: R$ ${meFmtValor(i.valor)} – Enviar até: ${i.prazo ? meFmtData(i.prazo) : '[PRAZO NÃO DEFINIDO]'}`);

        return [
            'Olá!',
            '',
            'Seguem em anexo os autos de infração e os requerimentos de indicação do condutor das infrações abaixo:',
            '',
            ...linhas,
            '',
            `Valor total das multas: R$ ${meFmtValor(Math.round(total * 100) / 100)}.`,
            '',
            ...rodape,
            '',
            'Enviar até o prazo indicado para cada infração.',
            '',
            'Atenciosamente,',
            'Alugar Veículos'
        ].join('\n');
    }

    // Lote misto: separa claramente as multas por não identificação do
    // infrator (só o auto, sem requerimento/prazo) das demais (regra normal).
    const totalNic = nic.reduce((s, i) => s + (Number(i.valor) || 0), 0);
    const linhasNic = nic.map(i => `- Veículo ${i.placa || 'sem placa'} – Infração ${i.infracao || 'sem número'} – Valor: R$ ${meFmtValor(i.valor)}`);
    const totalNormais = normais.reduce((s, i) => s + (Number(i.valor) || 0), 0);
    const linhasNormais = normais.map(i =>
        `- Veículo ${i.placa || 'sem placa'} – Infração ${i.infracao || 'sem número'} – Valor: R$ ${meFmtValor(i.valor)} – Enviar até: ${i.prazo ? meFmtData(i.prazo) : '[PRAZO NÃO DEFINIDO]'}`);

    return [
        'Olá!',
        '',
        'Este e-mail reúne infrações de dois tipos diferentes:',
        '',
        'Por não identificação do infrator (segue somente o auto de infração, sem requerimento):',
        ...linhasNic,
        `Valor: R$ ${meFmtValor(Math.round(totalNic * 100) / 100)}.`,
        '',
        'Com indicação de condutor (seguem o auto de infração e o requerimento):',
        ...linhasNormais,
        `Valor: R$ ${meFmtValor(Math.round(totalNormais * 100) / 100)}.`,
        '',
        ...rodape,
        '',
        'Para as infrações com indicação de condutor, enviar até o prazo indicado para cada uma.',
        '',
        'Atenciosamente,',
        'Alugar Veículos'
    ].join('\n');
}

// Nome do anexo no e-mail: "<infração> - <tipo>.pdf" (numerado se repetir).
function nomesAnexosEmail(anexos){
    const usados = {};
    return anexos.map(a => {
        const base = `${a.infracao || 'multa ' + a.multa_id} - ${TIPOS_ANEXO[a.tipo] || 'Documento'}`.replace(/[\\/:*?"<>|]/g, '-');
        usados[base] = (usados[base] || 0) + 1;
        return usados[base] === 1 ? `${base}.pdf` : `${base} (${usados[base]}).pdf`;
    });
}

// --- MIME (RFC 2822 / 2045 / 2047 / 2231), montado à mão para a Gmail API

function utf8Bytes(str){
    return new TextEncoder().encode(str);
}

function bytesParaBase64(bytes){
    let bin = '';
    const passo = 0x8000;
    for(let i = 0; i < bytes.length; i += passo){
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + passo));
    }
    return btoa(bin);
}

function quebrarLinhas76(b64){
    return b64.replace(/(.{76})/g, '$1\r\n');
}

// Cabeçalho com acentos: palavras codificadas =?UTF-8?B?...?=, quebradas em
// pedaços sem cortar caracteres no meio (cada palavra <= 75 caracteres).
function codificarCabecalho(texto){
    if(/^[\x20-\x7e]*$/.test(texto)) return texto;
    const partes = [];
    let atual = '';
    for(const ch of texto){
        if(utf8Bytes(atual + ch).length > 42){
            partes.push(atual);
            atual = ch;
        } else {
            atual += ch;
        }
    }
    if(atual) partes.push(atual);
    return partes.map(p => `=?UTF-8?B?${bytesParaBase64(utf8Bytes(p))}?=`).join('\r\n ');
}

function montarMime({de, nomeDe, para, cc, assunto, texto, anexos}){
    const fronteira = 'alugar_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const L = [];
    L.push(`From: ${codificarCabecalho(nomeDe)} <${de}>`);
    L.push(`To: ${para.join(', ')}`);
    if(cc && cc.length) L.push(`Cc: ${cc.join(', ')}`);
    L.push(`Subject: ${codificarCabecalho(assunto)}`);
    L.push('MIME-Version: 1.0');
    L.push(`Content-Type: multipart/mixed; boundary="${fronteira}"`);
    L.push('');
    L.push(`--${fronteira}`);
    L.push('Content-Type: text/plain; charset="UTF-8"');
    L.push('Content-Transfer-Encoding: base64');
    L.push('');
    L.push(quebrarLinhas76(bytesParaBase64(utf8Bytes(texto.replace(/\r?\n/g, '\r\n')))));
    (anexos || []).forEach(a => {
        const ascii = a.nome.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
        const rfc2231 = encodeURIComponent(a.nome).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
        L.push(`--${fronteira}`);
        L.push(`Content-Type: application/pdf; name="${ascii}"`);
        L.push(`Content-Disposition: attachment; filename="${ascii}"; filename*=UTF-8''${rfc2231}`);
        L.push('Content-Transfer-Encoding: base64');
        L.push('');
        L.push(quebrarLinhas76(bytesParaBase64(a.bytes)));
    });
    L.push(`--${fronteira}--`);
    L.push('');
    return L.join('\r\n');
}

function arquivoEhPdf(bytesIniciais){
    // "%PDF"
    return bytesIniciais.length >= 4 && bytesIniciais[0] === 0x25 && bytesIniciais[1] === 0x50 && bytesIniciais[2] === 0x44 && bytesIniciais[3] === 0x46;
}

// ====================================================================== estado / dados

let anexosPorMulta = new Map();   // multa_id -> [anexo]
let emailsPorMulta = new Map();   // multa_id -> [registro de envio]
// Não existe vínculo de contrato/cliente aqui (ver empresaResponsavelNaData
// acima) - o "vinculosEmpresas" da tela de Multas da frota não tem equivalente
// nesta tela; mantido como array vazio só para não quebrar quem ainda chamar
// empresaResponsavelNaData(vinculosEmpresas, ...) passando esse 1º argumento.
let vinculosEmpresas = [];
let recursosEmailDisponiveis = true;
let avisoRecursosEmail = '';

// Chamada por carregar() em multas-terceiros.js antes de desenhar a tabela.
async function carregarDadosAnexosEmails(){

    const [anx, ems] = await Promise.all([
        supabaseClient.from('multas_terceiros_anexos').select('id, multa_id, tipo, nome_arquivo, tamanho, drive_file_id, criado_em, atualizado_em').order('id'),
        supabaseClient.from('multas_terceiros_emails').select('id, multa_ids, enviado_em, destinatarios, cc, assunto, mensagem, anexos, itens, empresa_id, empresa_nome, gmail_message_id, reenvio_de, usuario').order('enviado_em', {ascending: false})
    ]);

    recursosEmailDisponiveis = !anx.error && !ems.error;
    avisoRecursosEmail = recursosEmailDisponiveis ? '' :
        'As tabelas de anexos/e-mails de terceiros ainda não existem no banco (rode o script sql/2026-12-multas-terceiros.sql no Supabase). Detalhe: ' + (anx.error || ems.error).message;

    anexosPorMulta = new Map();
    (anx.data || []).forEach(a => {
        if(!anexosPorMulta.has(a.multa_id)) anexosPorMulta.set(a.multa_id, []);
        anexosPorMulta.get(a.multa_id).push(a);
    });

    emailsPorMulta = new Map();
    (ems.data || []).forEach(e => {
        (e.multa_ids || []).forEach(id => {
            id = Number(id);
            if(!emailsPorMulta.has(id)) emailsPorMulta.set(id, []);
            emailsPorMulta.get(id).push(e);
        });
    });

}

// Botões extras da coluna Ações (chamado por renderizarLista em multas.js).
function botoesAnexoEmail(m){
    const qtdAnexos = (anexosPorMulta.get(m.id) || []).length;
    const envios = emailsPorMulta.get(m.id) || [];
    const corClipe = qtdAnexos > 0 ? 'btn-success' : 'btn-outline-secondary';
    const corEnvelope = envios.length > 0 ? 'btn-success' : 'btn-outline-secondary';
    const tituloClipe = qtdAnexos > 0 ? `${qtdAnexos} documento${qtdAnexos > 1 ? 's' : ''} anexado${qtdAnexos > 1 ? 's' : ''}` : 'Anexar documentos (PDF)';
    const tituloEnvelope = envios.length > 0
        ? `E-mail enviado ${envios.length}x (último em ${new Date(envios[0].enviado_em).toLocaleString('pt-BR')}) - clique para ver o histórico ou reenviar`
        : 'Enviar e-mail para o proprietário cadastrado do veículo';
    return `
        <button class="btn btn-sm ${corClipe}" title="${meEsc(tituloClipe)}" onclick="abrirAnexosMulta(${m.id})"><i class="bi bi-paperclip"></i></button>
        <button class="btn btn-sm ${corEnvelope}" title="${meEsc(tituloEnvelope)}" onclick="clicarEnvelopeMulta(${m.id})"><i class="bi bi-envelope${envios.length > 0 ? '-check' : ''}"></i></button>`;
}

function exigirRecursosEmail(){
    if(!recursosEmailDisponiveis){
        alert(avisoRecursosEmail);
        return false;
    }
    return true;
}

// ====================================================================== Google (OAuth / Drive / Gmail)
//
// Duas conexões Google independentes nesta aba - ver comentário no topo do
// arquivo. "Google" (sem sufixo) = Drive/anexos, conta alugarveiculos@gmail.com.
// "GoogleEnvio" = Gmail/envio, conta mgrupo.adm@gmail.com. Nada é compartilhado
// entre as duas: tokens, clientes OAuth, pedidos pendentes e botões são todos
// variáveis separadas.

const ESCOPOS_ANEXOS = ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'].join(' ');

function carregarScriptGoogle(){
    if(window.google?.accounts?.oauth2) return Promise.resolve();
    return new Promise((ok, falha) => {
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = () => ok();
        s.onerror = () => falha(new Error('Não foi possível carregar o login do Google (verifique a internet ou bloqueadores).'));
        document.head.appendChild(s);
    });
}

// -------------------------------------------------------------- anexos (Drive, alugarveiculos@gmail.com)

let googleToken = null;          // {access_token, expira_em}
let googleTokenClient = null;
let googlePedidoPendente = null;   // {ok, falha} do pedido de token em andamento

function googleConfigurado(){
    return !!GOOGLE_CLIENT_ID;
}

function prepararClienteGoogle(){
    if(googleTokenClient || !googleConfigurado() || !window.google?.accounts?.oauth2) return;
    googleTokenClient = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: ESCOPOS_ANEXOS,
        login_hint: EMAIL_ANEXOS,
        callback: r => {
            const p = googlePedidoPendente; googlePedidoPendente = null;
            if(!p) return;
            r.error ? p.falha(new Error('Login Google recusado: ' + (r.error_description || r.error))) : p.ok(r);
        },
        error_callback: e => {
            const p = googlePedidoPendente; googlePedidoPendente = null;
            if(!p) return;
            p.falha(new Error(e?.type === 'popup_failed_to_open'
                ? 'o Chrome bloqueou a janela de login do Google. Clique no botão "Conectar Google (anexos)" (acima da tabela) e depois tente de novo. Se continuar, permita pop-ups para este site.'
                : 'login Google cancelado (' + (e?.type || 'erro') + ').'));
        }
    });
}

if(googleConfigurado() && typeof document !== 'undefined'){
    carregarScriptGoogle().then(prepararClienteGoogle).catch(() => {});
}

function atualizarBotaoGoogle(){
    const b = document.getElementById('btnConectarGoogle');
    if(!b) return;
    const ok = googleToken && googleToken.expira_em > Date.now() + 60000;
    b.className = 'btn btn-sm ' + (ok ? 'btn-outline-success' : 'btn-outline-secondary');
    b.innerHTML = ok
        ? `<i class="bi bi-google"></i> Google conectado (anexos) <span class="opacity-75">- ${meEsc(EMAIL_ANEXOS)}</span>`
        : '<i class="bi bi-google"></i> Conectar Google (anexos)';
}

// Botão "Conectar Google (anexos)" (barra acima da tabela).
async function conectarGoogle(){
    try {
        await obterTokenGoogle();
    } catch(e){
        alert('Não foi possível conectar ao Google (anexos): ' + e.message);
    }
    atualizarBotaoGoogle();
}

// Pede (ou reaproveita) o token de acesso para os ANEXOS (Google Drive). Abre
// o popup do Google quando necessário. Recusa qualquer conta que não seja
// alugarveiculos@gmail.com (onde já estão guardados todos os PDFs anexados).
async function obterTokenGoogle(){

    if(!googleConfigurado()){
        throw new Error('Integração com o Google (anexos) ainda não configurada: falta o ID do cliente OAuth (GOOGLE_CLIENT_ID em multas-terceiros-email.js). Veja as instruções no topo desse arquivo.');
    }

    if(googleToken && googleToken.expira_em > Date.now() + 60000){
        return googleToken.access_token;
    }

    if(!googleTokenClient){
        await carregarScriptGoogle();
        prepararClienteGoogle();
    }

    const resposta = await new Promise((ok, falha) => {
        if(googlePedidoPendente) googlePedidoPendente.falha(new Error('substituído por um novo pedido de login'));
        googlePedidoPendente = {ok, falha};
        googleTokenClient.requestAccessToken({prompt: googleToken ? '' : 'consent'});
    });

    if(!google.accounts.oauth2.hasGrantedAllScopes(resposta, 'https://www.googleapis.com/auth/drive.file')){
        throw new Error('É preciso marcar a permissão pedida (arquivos do Drive criados pelo sistema).');
    }

    const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {headers: {Authorization: 'Bearer ' + resposta.access_token}}).then(r => r.json());
    if(String(info.email || '').toLowerCase() !== EMAIL_ANEXOS){
        try { google.accounts.oauth2.revoke(resposta.access_token); } catch(e){}
        throw new Error(`A conta Google conectada (${info.email || 'desconhecida'}) não é ${EMAIL_ANEXOS}. Entre com a conta onde os anexos já estão guardados.`);
    }

    googleToken = {access_token: resposta.access_token, expira_em: Date.now() + (Number(resposta.expires_in) || 3600) * 1000};
    atualizarBotaoGoogle();
    return googleToken.access_token;

}

async function googleFetch(url, opcoes){
    const token = await obterTokenGoogle();
    opcoes = opcoes || {};
    opcoes.headers = Object.assign({}, opcoes.headers, {Authorization: 'Bearer ' + token});
    const r = await fetch(url, opcoes);
    if(r.status === 401){
        googleToken = null;
    }
    if(!r.ok){
        let detalhe = '';
        try { detalhe = (await r.json()).error?.message || ''; } catch(e){}
        throw new Error(`Google respondeu ${r.status}${detalhe ? ': ' + detalhe : ''}`);
    }
    return r;
}

// -------------------------------------------------------------- envio (Gmail, mgrupo.adm@gmail.com)
//
// Não há mais OAuth de envio no navegador (removido em 2026-12-23): o envio
// passou a ser feito pela Edge Function "enviar-email-multas-terceiros" (ver
// enviarEmailPreparado(), mais abaixo), usando o Refresh/Access Token do
// Google guardados só no servidor. Veja o comentário no topo deste arquivo.

let pastaDriveId = null;

async function garantirPastaDrive(){
    if(pastaDriveId) return pastaDriveId;
    const q = encodeURIComponent(`name='${PASTA_DRIVE_MULTAS.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const lista = await (await googleFetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&spaces=drive`)).json();
    if(lista.files && lista.files.length){
        pastaDriveId = lista.files[0].id;
        return pastaDriveId;
    }
    const criada = await (await googleFetch('https://www.googleapis.com/drive/v3/files?fields=id', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: PASTA_DRIVE_MULTAS, mimeType: 'application/vnd.google-apps.folder'})
    })).json();
    pastaDriveId = criada.id;
    return pastaDriveId;
}

async function driveEnviarPdf(arquivo, nomeNoDrive){
    const pasta = await garantirPastaDrive();
    const meta = {name: nomeNoDrive, mimeType: 'application/pdf', parents: [pasta]};
    const corpo = new FormData();
    corpo.append('metadata', new Blob([JSON.stringify(meta)], {type: 'application/json'}));
    corpo.append('file', arquivo, nomeNoDrive);
    const r = await googleFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,size', {method: 'POST', body: corpo});
    return r.json();
}

async function driveBaixar(fileId){
    const r = await googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
    return r.blob();
}

// Manda para a lixeira do Drive (recuperável por 30 dias), não apaga de vez.
async function driveLixeira(fileId){
    await googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({trashed: true})
    });
}

// Codifica o MIME bruto em base64url, formato exigido pelo campo "raw" da
// Gmail API. O envio em si é feito pela Edge Function (ver
// enviarEmailPreparado(), mais abaixo) - o navegador nunca fala direto com a
// Gmail API para mandar e-mail.
function base64Url(str){
    return bytesParaBase64(utf8Bytes(str)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ====================================================================== modais (criados sob demanda)

function garantirModal(id, tamanho){
    let el = document.getElementById(id);
    if(el) return el;
    el = document.createElement('div');
    el.className = 'modal fade';
    el.id = id;
    el.tabIndex = -1;
    el.innerHTML = `<div class="modal-dialog ${tamanho || 'modal-lg'} modal-dialog-scrollable"><div class="modal-content"></div></div>`;
    document.body.appendChild(el);
    return el;
}

function mostrarModal(el){
    bootstrap.Modal.getOrCreateInstance(el).show();
}

function esconderModal(el){
    const inst = bootstrap.Modal.getInstance(el);
    if(inst) inst.hide();
}

function multaPorId(id){
    return (multasCache || []).find(m => m.id === id);
}

function fmtTamanho(n){
    if(!n && n !== 0) return '';
    return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ====================================================================== anexos

let anexosMultaAtual = null;

function abrirAnexosMulta(multaId){
    if(!exigirRecursosEmail()) return;
    anexosMultaAtual = multaId;
    const el = garantirModal('modalAnexosMulta');
    desenharModalAnexos();
    mostrarModal(el);
}

function desenharModalAnexos(msg, tipoMsg){
    const el = garantirModal('modalAnexosMulta');
    const m = multaPorId(anexosMultaAtual) || {};
    const anexos = anexosPorMulta.get(anexosMultaAtual) || [];

    const linhas = anexos.map(a => `
        <tr>
            <td><span class="badge ${a.tipo === 'auto' ? 'bg-primary' : (a.tipo === 'requerimento' ? 'bg-info text-dark' : (a.tipo === 'boleto' ? 'bg-warning text-dark' : 'bg-secondary'))}">${meEsc(TIPOS_ANEXO[a.tipo] || a.tipo)}</span></td>
            <td class="text-break">${meEsc(a.nome_arquivo)}</td>
            <td class="text-nowrap">${fmtTamanho(a.tamanho)}</td>
            <td class="text-nowrap">${new Date(a.atualizado_em || a.criado_em).toLocaleDateString('pt-BR')}</td>
            <td class="text-nowrap">
                <button class="btn btn-sm btn-outline-primary" title="Visualizar" onclick="visualizarAnexo(${a.id})"><i class="bi bi-eye"></i></button>
                <button class="btn btn-sm btn-outline-secondary" title="Baixar" onclick="baixarAnexo(${a.id})"><i class="bi bi-download"></i></button>
                <button class="btn btn-sm btn-outline-warning" title="Substituir" onclick="substituirAnexo(${a.id})"><i class="bi bi-arrow-repeat"></i></button>
                <button class="btn btn-sm btn-outline-danger" title="Excluir" onclick="excluirAnexo(${a.id})"><i class="bi bi-trash"></i></button>
            </td>
        </tr>`).join('');

    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-paperclip"></i> Documentos da multa #${m.id ?? ''} – ${meEsc(m.numero_auto || '')} ${m.veiculos_terceiros?.placa ? '(' + meEsc(m.veiculos_terceiros.placa) + ')' : ''}</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${msg ? `<div class="alert alert-${tipoMsg || 'info'} py-2">${msg}</div>` : ''}
            <div class="table-responsive mb-3">
                <table class="table table-sm align-middle mb-0">
                    <thead><tr><th>Tipo</th><th>Arquivo</th><th>Tamanho</th><th>Data</th><th>Ações</th></tr></thead>
                    <tbody>${linhas || '<tr><td colspan="5" class="text-muted">Nenhum documento anexado.</td></tr>'}</tbody>
                </table>
            </div>
            <div class="border rounded p-2 bg-light">
                <div class="row g-2 align-items-end">
                    <div class="col-12 col-md-4">
                        <label class="form-label mb-0 small">Tipo do documento</label>
                        <select id="anexoTipoNovo" class="form-select form-select-sm">
                            <option value="auto">Auto de infração</option>
                            <option value="requerimento">Requerimento de indicação do condutor</option>
                            <option value="outro">Outro documento</option>
                        </select>
                    </div>
                    <div class="col-12 col-md-5">
                        <label class="form-label mb-0 small">Arquivo(s) PDF</label>
                        <input id="anexoArquivosNovo" type="file" class="form-control form-control-sm" accept="application/pdf,.pdf" multiple>
                    </div>
                    <div class="col-12 col-md-3">
                        <button id="btnAnexarPdf" class="btn btn-sm btn-primary w-100" onclick="anexarPdfs()"><i class="bi bi-upload"></i> Anexar</button>
                    </div>
                </div>
                <div class="small text-muted mt-1">Os arquivos ficam no Google Drive de ${EMAIL_ANEXOS} (privado). Pode anexar vários PDFs por multa.</div>
            </div>
            <input id="anexoArquivoSubstituto" type="file" accept="application/pdf,.pdf" class="d-none">
        </div>`;
}

async function lerArquivoPdf(arquivo){
    const cabeca = new Uint8Array(await arquivo.slice(0, 5).arrayBuffer());
    if(!arquivoEhPdf(cabeca)) throw new Error(`"${arquivo.name}" não é um PDF válido.`);
}

function nomeNoDrive(multa, tipo, nomeOriginal){
    const base = [multa.veiculos_terceiros?.placa, multa.numero_auto, tipo].filter(Boolean).join('_');
    return `multa${multa.id}_${base}_${Date.now()}_${nomeOriginal}`.replace(/[\\/:*?"<>|]/g, '-');
}

async function anexarPdfs(){
    const input = document.getElementById('anexoArquivosNovo');
    const tipo = document.getElementById('anexoTipoNovo').value;
    const arquivos = [...(input.files || [])];
    if(arquivos.length === 0){ alert('Escolha pelo menos um arquivo PDF.'); return; }
    const multa = multaPorId(anexosMultaAtual);
    const btn = document.getElementById('btnAnexarPdf');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Enviando...';
    try {
        await obterTokenGoogle();   // primeiro passo, ainda dentro do clique
    } catch(e){
        desenharModalAnexos('Nenhum arquivo foi anexado: ' + meEsc(e.message), 'danger');
        return;
    }
    let ok = 0;
    const erros = [];
    for(const arq of arquivos){
        try {
            await lerArquivoPdf(arq);
            const up = await driveEnviarPdf(arq, nomeNoDrive(multa, tipo, arq.name));
            const {error} = await supabaseClient.from('multas_terceiros_anexos').insert({
                multa_id: multa.id, tipo, nome_arquivo: arq.name, tamanho: arq.size,
                drive_file_id: up.id, usuario: localStorage.getItem('usuarioLogado') || null
            });
            if(error){
                try { await driveLixeira(up.id); } catch(e){}
                throw new Error(error.message);
            }
            ok++;
        } catch(e){
            erros.push(`${arq.name}: ${e.message}`);
        }
    }
    await recarregarAnexosEmails();
    desenharModalAnexos(
        (ok ? `${ok} arquivo${ok > 1 ? 's' : ''} anexado${ok > 1 ? 's' : ''}.` : '') + (erros.length ? '<br>Erros:<br>' + erros.map(meEsc).join('<br>') : ''),
        erros.length ? 'warning' : 'success');
}

function anexoPorId(id){
    for(const lista of anexosPorMulta.values()){
        const a = lista.find(x => x.id === id);
        if(a) return a;
    }
    return null;
}

async function visualizarAnexo(id){
    const a = anexoPorId(id);
    try { await obterTokenGoogle(); } catch(e){ alert('Não foi possível abrir o documento: ' + e.message); return; }
    const janela = window.open('', '_blank');   // abre já (antes do await) para não ser bloqueado como pop-up
    try {
        const blob = await driveBaixar(a.drive_file_id);
        const url = URL.createObjectURL(new Blob([blob], {type: 'application/pdf'}));
        if(janela) janela.location.href = url; else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
    } catch(e){
        if(janela) janela.close();
        alert('Não foi possível abrir o documento: ' + e.message);
    }
}

async function baixarAnexo(id){
    const a = anexoPorId(id);
    try {
        await obterTokenGoogle();
        const blob = await driveBaixar(a.drive_file_id);
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = a.nome_arquivo;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch(e){
        alert('Não foi possível baixar o documento: ' + e.message);
    }
}

function substituirAnexo(id){
    const a = anexoPorId(id);
    const input = document.getElementById('anexoArquivoSubstituto');
    input.value = '';
    input.onchange = async () => {
        const arq = input.files && input.files[0];
        if(!arq) return;
        if(!confirm(`Substituir "${a.nome_arquivo}" por "${arq.name}"? O arquivo antigo vai para a lixeira do Google Drive.`)) return;
        try {
            await obterTokenGoogle();
            await lerArquivoPdf(arq);
            const multa = multaPorId(a.multa_id);
            const up = await driveEnviarPdf(arq, nomeNoDrive(multa, a.tipo, arq.name));
            const {error} = await supabaseClient.from('multas_terceiros_anexos').update({
                nome_arquivo: arq.name, tamanho: arq.size, drive_file_id: up.id,
                atualizado_em: new Date().toISOString(), usuario: localStorage.getItem('usuarioLogado') || null
            }).eq('id', a.id);
            if(error){
                try { await driveLixeira(up.id); } catch(e){}
                throw new Error(error.message);
            }
            try { await driveLixeira(a.drive_file_id); } catch(e){ /* o novo já está gravado; o antigo fica no Drive */ }
            await recarregarAnexosEmails();
            desenharModalAnexos('Documento substituído.', 'success');
        } catch(e){
            desenharModalAnexos('Não foi possível substituir: ' + meEsc(e.message), 'danger');
        }
    };
    input.click();
}

async function excluirAnexo(id){
    const a = anexoPorId(id);
    if(!confirm(`Excluir o documento "${a.nome_arquivo}"? Ele vai para a lixeira do Google Drive (recuperável por 30 dias). O histórico de e-mails já enviados não muda.`)) return;
    try {
        try { await driveLixeira(a.drive_file_id); } catch(e){
            if(!confirm('Não foi possível mover o arquivo para a lixeira do Drive (' + e.message + '). Remover mesmo assim só do sistema?')) return;
        }
        const {error} = await supabaseClient.from('multas_terceiros_anexos').delete().eq('id', a.id);
        if(error) throw new Error(error.message);
        await recarregarAnexosEmails();
        desenharModalAnexos('Documento excluído.', 'success');
    } catch(e){
        desenharModalAnexos('Não foi possível excluir: ' + meEsc(e.message), 'danger');
    }
}

// Recarrega só anexos/e-mails e redesenha a tabela (sem perder seleção/filtro).
async function recarregarAnexosEmails(){
    await carregarDadosAnexosEmails();
    renderizarLista(listaExibidaAtual);
}

// ====================================================================== e-mail

let envioAtual = null;   // estado da janela de preparação

function clicarEnvelopeMulta(multaId){
    if(!exigirRecursosEmail()) return;
    if((emailsPorMulta.get(multaId) || []).length > 0){
        abrirHistoricoEmails(multaId);
    } else {
        prepararEmail([multaId]);
    }
}

// Botão "ENVIAR MULTAS POR E-MAIL" (usa a seleção existente da tabela).
function enviarMultasSelecionadasPorEmail(){
    if(!exigirRecursosEmail()) return;
    const ids = (multasCache || []).filter(m => multasSelecionadas.has(m.id)).map(m => m.id);
    if(ids.length === 0){ alert('Selecione pelo menos uma multa.'); return; }
    prepararEmail(ids);
}

// Agrupa multas pelo proprietário do veículo de terceiro (sem depender de
// data - ver empresaResponsavelNaData acima).
function agruparMultasPorEmpresa(multas){
    const grupos = new Map();
    multas.forEach(m => {
        const emp = empresaResponsavelNaData(vinculosEmpresas, m.veiculo_id);
        const chave = emp ? 'c' + emp.id : 'sem';
        if(!grupos.has(chave)) grupos.set(chave, {empresa: emp, multas: []});
        grupos.get(chave).multas.push(m);
    });
    return [...grupos.values()];
}

// ---------------------------------------------------------------- escolha do requerimento
// Antes de montar o e-mail, abre uma janela para escolher, por multa, qual
// requerimento do veículo vai anexado (Requerimento Infração / DNIT / nenhum).
// Os arquivos vêm dos botões verdes ao lado do Renavam (multas-requerimentos.js).

const OPCOES_REQUERIMENTO = [
    ['infracao', 'Requerimento Infração'],
    ['dnit', 'Requerimento Infração DNIT'],
    ['', 'Nenhum requerimento']
];

let escolhaRequerimentoPendente = null;   // {multaIds, reenvio}

function requerimentoDoVeiculo(veiculoId, tipo){
    return (tipo && typeof requerimentoDe === 'function') ? requerimentoDe(veiculoId, tipo) : null;
}

// Tipo escolhido num envio anterior desta multa (para o "Reenviar").
function requerimentoUsadoAntes(reenvio, multaId){
    const a = ((reenvio && reenvio.anexos) || []).find(x => Number(x.multa_id) === multaId && x.requerimento_tipo);
    return a ? a.requerimento_tipo : null;
}

function abrirEscolhaRequerimentos(multaIds, reenvio){
    const multas = multaIds.map(multaPorId).filter(Boolean);

    // Multa por não identificação do infrator: não há condutor a indicar, logo
    // não há requerimento a escolher. Se o lote for só desse tipo, pula esta
    // tela e vai direto para o e-mail (prepararEmail já filtra os anexos).
    if(multas.length && multas.every(m => ehInfracaoNaoIdentificacao(m.observacao))){
        prepararEmail(multas.map(m => m.id), reenvio, {});
        return;
    }

    escolhaRequerimentoPendente = {multaIds: multas.map(m => m.id), reenvio: reenvio || null};
    const el = garantirModal('modalEscolhaRequerimento', 'modal-lg');
    const linhas = multas.map(m => {
        const nic = ehInfracaoNaoIdentificacao(m.observacao);
        const qtdClipe = (anexosPorMulta.get(m.id) || []).length;
        const padrao = requerimentoUsadoAntes(reenvio, m.id) ?? 'infracao';
        const opcoes = OPCOES_REQUERIMENTO.map(([v, rotulo]) => {
            const falta = v && !requerimentoDoVeiculo(m.veiculo_id, v);
            return `<option value="${v}" ${v === padrao ? 'selected' : ''}>${rotulo}${falta ? ' (sem arquivo neste veículo)' : ''}</option>`;
        }).join('');
        return `
        <tr>
            <td>${meEsc(m.veiculos_terceiros?.placa || '')}</td>
            <td>${meEsc(m.numero_auto || '#' + m.id)}</td>
            <td>${qtdClipe ? `<span class="text-success"><i class="bi bi-paperclip"></i> ${qtdClipe} PDF${qtdClipe > 1 ? 's' : ''}</span>` : '<span class="text-danger"><i class="bi bi-exclamation-triangle"></i> sem anexo</span>'}</td>
            <td style="min-width:240px">${nic ? '<span class="text-muted small"><i class="bi bi-slash-circle"></i> não identificação do infrator – sem requerimento</span>' : `<select class="form-select form-select-sm sel-req-multa" data-multa="${m.id}">${opcoes}</select>`}</td>
        </tr>`;
    }).join('');
    const semClipe = multas.filter(m => !(anexosPorMulta.get(m.id) || []).length);
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-file-earmark-text"></i> Qual requerimento anexar?</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${semClipe.length ? `<div class="alert alert-warning py-2"><i class="bi bi-exclamation-triangle"></i> Sem PDF no ícone de clipe: ${semClipe.map(m => '<b>' + meEsc((m.veiculos_terceiros?.placa || '') + ' / ' + (m.numero_auto || '#' + m.id)) + '</b>').join(', ')}. O e-mail vai sem o auto de infração dessa(s) multa(s), a menos que você anexe pelo clipe antes.</div>` : ''}
            ${multas.length > 1 ? `
            <div class="d-flex align-items-center gap-2 mb-2">
                <span class="small">Aplicar a todas:</span>
                <select class="form-select form-select-sm w-auto" onchange="document.querySelectorAll('.sel-req-multa').forEach(s => s.value = this.value)">
                    <option value="" disabled selected>escolha...</option>
                    ${OPCOES_REQUERIMENTO.map(([v, r]) => `<option value="${v}">${r}</option>`).join('')}
                </select>
            </div>` : ''}
            <div class="table-responsive">
                <table class="table table-sm align-middle mb-0">
                    <thead><tr><th>Placa</th><th>Infração</th><th>PDF no clipe</th><th>Requerimento</th></tr></thead>
                    <tbody>${linhas}</tbody>
                </table>
            </div>
            <div class="small text-muted mt-2">Vão anexados automaticamente: os PDFs do clipe de cada multa e o requerimento escolhido (arquivo do botão verde do veículo).</div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
            <button class="btn btn-primary" onclick="confirmarEscolhaRequerimentos()">Continuar <i class="bi bi-arrow-right"></i></button>
        </div>`;
    mostrarModal(el);
}

function confirmarEscolhaRequerimentos(){
    const escolhas = {};
    document.querySelectorAll('.sel-req-multa').forEach(s => { escolhas[Number(s.dataset.multa)] = s.value || null; });
    const pend = escolhaRequerimentoPendente;
    const el = document.getElementById('modalEscolhaRequerimento');
    const abrir = () => prepararEmail(pend.multaIds, pend.reenvio, escolhas);
    if(el && el.classList.contains('show')){
        el.addEventListener('hidden.bs.modal', abrir, {once: true});
        esconderModal(el);
    } else {
        abrir();
    }
}

function prepararEmail(multaIds, reenvio, escolhas){

    const multas = multaIds.map(multaPorId).filter(Boolean);
    if(multas.length === 0){ alert('Multa(s) não encontrada(s) - recarregue a página.'); return; }

    const grupos = agruparMultasPorEmpresa(multas);
    if(grupos.length > 1){
        const desc = grupos.map(g => `• ${g.empresa ? g.empresa.nome : 'Sem proprietário cadastrado'}: ` + g.multas.map(m => `${m.veiculos_terceiros?.placa || '?'} / ${m.numero_auto || '#' + m.id}`).join(', ')).join('\n');
        alert('As multas selecionadas são de proprietários diferentes. Não é possível misturá-las no mesmo e-mail - selecione as de um proprietário (veículo) por vez.\n\n' + desc);
        return;
    }

    // Primeiro passo: escolher o requerimento de cada multa.
    if(escolhas === undefined){
        abrirEscolhaRequerimentos(multas.map(m => m.id), reenvio);
        return;
    }

    const grupo = grupos[0];
    const hoje = meDataLocalIso();

    envioAtual = {
        multaIds: multas.map(m => m.id),
        empresa: grupo.empresa,
        reenvioDe: reenvio ? reenvio.id : null,
        textoEditado: false,
        itens: multas.map(m => {
            const nic = ehInfracaoNaoIdentificacao(m.observacao);
            const anterior = reenvio && (reenvio.itens || []).find(i => Number(i.multa_id) === m.id);
            // Multa por não identificação do infrator: sem prazo de indicação
            // (não há condutor a indicar), então nem calcula o prazo automático.
            const prazoAuto = nic ? null : calcularPrazoIndicacao(m.data_limite_defesa);
            return {
                multa_id: m.id,
                placa: m.veiculos_terceiros?.placa || '',
                infracao: m.numero_auto || '',
                valor: m.valor,
                data_limite: m.data_limite_defesa || null,
                prazoAuto,
                prazo: nic ? null : (prazoAuto && !prazoJaPassou(prazoAuto, hoje) ? prazoAuto : (anterior?.prazo && !prazoJaPassou(anterior.prazo, hoje) ? anterior.prazo : prazoAuto)),
                naoIdentificacao: nic
            };
        })
    };

    const anexos = [];
    envioAtual.semClipe = [];
    envioAtual.requerimentoFaltando = [];
    multas.forEach(m => {
        // Multa por não identificação do infrator: só o auto de infração vai
        // anexado (nunca o requerimento), mesmo que uma escolha tenha vindo
        // pronta (ex.: fluxo da consulta DETRAN, que não passa por esta tela).
        const nic = ehInfracaoNaoIdentificacao(m.observacao);
        const doClipe = (anexosPorMulta.get(m.id) || []).filter(a => !nic || a.tipo === 'auto');
        if(doClipe.length === 0) envioAtual.semClipe.push(m);
        doClipe.forEach(a => anexos.push(Object.assign({}, a, {infracao: m.numero_auto})));
        const tipoReq = nic ? null : (escolhas ? escolhas[m.id] : null);
        if(tipoReq){
            const reg = requerimentoDoVeiculo(m.veiculo_id, tipoReq);
            if(reg){
                anexos.push({
                    id: null, requerimento_id: reg.id, requerimento_tipo: tipoReq, multa_id: m.id,
                    tipo: 'requerimento_' + tipoReq, nome_arquivo: reg.nome_arquivo, tamanho: reg.tamanho,
                    drive_file_id: reg.drive_file_id, infracao: m.numero_auto
                });
            } else {
                envioAtual.requerimentoFaltando.push({m, tipo: tipoReq});
            }
        }
    });
    const nomes = nomesAnexosEmail(anexos);
    envioAtual.anexos = anexos.map((a, i) => Object.assign(a, {nomeEmail: nomes[i], incluir: true}));

    const para = reenvio ? (reenvio.destinatarios || []).join(', ') : (grupo.empresa ? grupo.empresa.emails.join(', ') : '');
    const cc = reenvio ? (reenvio.cc || []).join(', ') : EMAIL_CC_PADRAO;

    const el = garantirModal('modalEmailMulta', 'modal-xl');
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-envelope"></i> ${reenvio ? 'Reenviar' : 'Preparar'} e-mail – ${multas.length} infração${multas.length > 1 ? 'ões' : ''}</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            <div id="emailAvisos"></div>
            <div class="row g-2 mb-2">
                <div class="col-12 col-md-6">
                    <label class="form-label mb-0 small">Remetente</label>
                    <input class="form-control form-control-sm" value="${NOME_REMETENTE} <${EMAIL_REMETENTE}>" readonly>
                </div>
                <div class="col-12 col-md-6">
                    <label class="form-label mb-0 small">Proprietário do veículo</label>
                    <input class="form-control form-control-sm" value="${meEsc(grupo.empresa ? grupo.empresa.nome : 'Nenhum proprietário cadastrado para este veículo')}" readonly>
                </div>
                <div class="col-12 col-md-6">
                    <label class="form-label mb-0 small">Para (separe vários com vírgula)</label>
                    <input id="emailPara" class="form-control form-control-sm" value="${meEsc(para)}" placeholder="email@proprietario.com.br">
                </div>
                <div class="col-12 col-md-6">
                    <label class="form-label mb-0 small">Cc (opcional)</label>
                    <input id="emailCc" class="form-control form-control-sm" value="${meEsc(cc)}">
                </div>
            </div>
            <label class="form-label mb-0 small">${envioAtual.itens.every(i => i.naoIdentificacao) ? 'Infrações (multa por não identificação do infrator - sem prazo de indicação)' : `Infrações e prazo para o proprietário devolver os documentos (${DIAS_ANTECEDENCIA_INDICACAO} dias corridos antes da data limite para indicação)`}</label>
            <div class="table-responsive mb-2">
                <table class="table table-sm align-middle mb-0">
                    <thead><tr><th>Placa</th><th>Infração</th><th class="text-end">Valor</th><th>Limite indicação (oficial)</th><th>Prazo no e-mail</th><th></th></tr></thead>
                    <tbody id="emailItens"></tbody>
                </table>
            </div>
            <label class="form-label mb-0 small">Assunto</label>
            <input id="emailAssunto" class="form-control form-control-sm mb-2">
            <div class="d-flex justify-content-between align-items-end">
                <label class="form-label mb-0 small">Mensagem (pode editar)</label>
                <button class="btn btn-link btn-sm p-0 mb-1" onclick="regerarTextoEmail(true)">Refazer texto automático</button>
            </div>
            <textarea id="emailTexto" class="form-control form-control-sm mb-2" rows="14" style="font-family:inherit"></textarea>
            <label class="form-label mb-0 small">Anexos (PDFs do clipe de cada multa + requerimento escolhido)</label>
            <div id="emailAnexos" class="border rounded p-2 small"></div>
        </div>
        <div class="modal-footer">
            <span id="emailStatus" class="me-auto small text-muted"></span>
            <button class="btn btn-outline-secondary" data-bs-dismiss="modal">Cancelar</button>
            <button id="btnEnviarEmail" class="btn btn-primary" onclick="enviarEmailPreparado()"><i class="bi bi-send"></i> ENVIAR E-MAIL</button>
        </div>`;

    desenharItensEmail();
    regerarTextoEmail(true);
    if(reenvio){
        document.getElementById('emailAssunto').value = reenvio.assunto;
        document.getElementById('emailTexto').value = reenvio.mensagem;
        envioAtual.textoEditado = true;
    }
    document.getElementById('emailTexto').addEventListener('input', () => { envioAtual.textoEditado = true; });
    desenharAnexosEmail();
    atualizarAvisosEmail();
    mostrarModal(el);
}

function desenharItensEmail(){
    const hoje = meDataLocalIso();
    document.getElementById('emailItens').innerHTML = envioAtual.itens.map((i, idx) => {
        // Multa por não identificação do infrator: não há prazo de indicação
        // (não há condutor a indicar) - mostra sem a coluna de data/entrada.
        if(i.naoIdentificacao){
            return `
        <tr>
            <td>${meEsc(i.placa)}</td>
            <td>${meEsc(i.infracao)}</td>
            <td class="text-end text-nowrap">R$ ${meFmtValor(i.valor)}</td>
            <td colspan="2" class="small text-muted">Não identificação do infrator - sem prazo de indicação (só o auto de infração é enviado)</td>
            <td class="small"><span class="badge bg-info text-dark">NIC</span></td>
        </tr>`;
        }
        const vencido = prazoJaPassou(i.prazo, hoje);
        const semPrazo = !i.prazo;
        return `
        <tr class="${vencido || semPrazo ? 'table-warning' : ''}">
            <td>${meEsc(i.placa)}</td>
            <td>${meEsc(i.infracao)}</td>
            <td class="text-end text-nowrap">R$ ${meFmtValor(i.valor)}</td>
            <td>${i.data_limite ? meFmtData(i.data_limite) : '<span class="text-danger">não cadastrada</span>'}</td>
            <td style="min-width:150px"><input type="date" class="form-control form-control-sm" value="${i.prazo || ''}" onchange="alterarPrazoEmail(${idx}, this.value)"></td>
            <td class="small">${semPrazo ? '<span class="text-danger">informe o prazo</span>' : (vencido ? '<span class="text-danger"><i class="bi bi-exclamation-triangle"></i> prazo já passou</span>' : (i.prazo !== i.prazoAuto ? 'ajustado' : 'automático'))}</td>
        </tr>`;
    }).join('');
}

function alterarPrazoEmail(idx, valor){
    envioAtual.itens[idx].prazo = valor || null;
    desenharItensEmail();
    regerarTextoEmail(false);
    atualizarAvisosEmail();
}

function regerarTextoEmail(forcar){
    document.getElementById('emailAssunto').value = montarAssuntoEmail(envioAtual.itens);
    if(envioAtual.textoEditado && !forcar){
        document.getElementById('emailStatus').textContent = 'Prazo alterado: o texto foi editado à mão, então não foi refeito. Use "Refazer texto automático" se quiser.';
        return;
    }
    document.getElementById('emailTexto').value = montarTextoEmail(envioAtual.itens);
    envioAtual.textoEditado = false;
}

function desenharAnexosEmail(){
    const box = document.getElementById('emailAnexos');
    if(envioAtual.anexos.length === 0){
        box.innerHTML = '<span class="text-danger">Nenhum documento anexado nestas multas. Use o ícone do clipe para anexar o auto de infração e o requerimento antes de enviar.</span>';
        return;
    }
    const total = envioAtual.anexos.filter(a => a.incluir).reduce((s, a) => s + (Number(a.tamanho) || 0), 0);
    box.innerHTML = envioAtual.anexos.map((a, idx) => `
        <div class="form-check">
            <input class="form-check-input" type="checkbox" id="emailAnx${idx}" ${a.incluir ? 'checked' : ''} onchange="envioAtual.anexos[${idx}].incluir = this.checked; desenharAnexosEmail(); atualizarAvisosEmail();">
            <label class="form-check-label" for="emailAnx${idx}"><i class="bi bi-file-earmark-pdf text-danger"></i> ${meEsc(a.nomeEmail)} <span class="text-muted">(${meEsc(a.nome_arquivo)}, ${fmtTamanho(a.tamanho)})</span></label>
        </div>`).join('') + `<div class="text-muted mt-1">Total: ${fmtTamanho(total)}${total > LIMITE_ANEXOS_BYTES ? ' <span class="text-danger">- acima do limite (18 MB de anexos)</span>' : ''}</div>`;
}

function atualizarAvisosEmail(){
    const hoje = meDataLocalIso();
    const avisos = [];
    const vencidos = envioAtual.itens.filter(i => prazoJaPassou(i.prazo, hoje));
    const semPrazo = envioAtual.itens.filter(i => !i.naoIdentificacao && !i.prazo);
    if(!envioAtual.empresa) avisos.push(['warning', 'Este veículo não está cadastrado (ou foi excluído) em "Cadastrar veículo de terceiro". Informe o destinatário manualmente.']);
    else if(envioAtual.empresa.emails.length === 0) avisos.push(['warning', `O proprietário ${meEsc(envioAtual.empresa.nome)} não tem e-mail cadastrado. Edite o veículo em "Cadastrar veículo de terceiro" e informe o e-mail do proprietário, ou informe o destinatário manualmente aqui.`]);
    if(vencidos.length) avisos.push(['danger', `<i class="bi bi-exclamation-triangle"></i> O prazo calculado já passou para: ${vencidos.map(i => meEsc(i.infracao || i.placa) + ' (' + meFmtData(i.prazo) + ')').join(', ')}. Ajuste a data na tabela abaixo antes de enviar (ou envie assim mesmo, se for o caso).`]);
    if(semPrazo.length) avisos.push(['danger', `Sem data limite para indicação cadastrada: ${semPrazo.map(i => meEsc(i.infracao || i.placa)).join(', ')}. Informe o prazo manualmente.`]);
    if((envioAtual.semClipe || []).length) avisos.push(['warning', `<i class="bi bi-paperclip"></i> Multa sem PDF no ícone de clipe: ${envioAtual.semClipe.map(m => '<b>' + meEsc((m.veiculos_terceiros?.placa || '') + ' / ' + (m.numero_auto || '#' + m.id)) + '</b>').join(', ')}.`]);
    if((envioAtual.requerimentoFaltando || []).length) avisos.push(['warning', `<i class="bi bi-file-earmark-text"></i> Requerimento escolhido sem arquivo no veículo (não será anexado): ${envioAtual.requerimentoFaltando.map(x => '<b>' + meEsc((x.m.veiculos_terceiros?.placa || '') + ' / ' + (x.m.numero_auto || '#' + x.m.id)) + '</b> (' + meEsc(TIPOS_ANEXO['requerimento_' + x.tipo]) + ')').join(', ')}.`]);
    if(!googleConfigurado()) avisos.push(['secondary', 'Integração com o Google (anexos) ainda não configurada (falta o ID do cliente OAuth). O envio não vai funcionar até isso ser feito.']);
    else if(!(googleToken && googleToken.expira_em > Date.now() + 60000)) avisos.push(['warning', `<i class="bi bi-google"></i> Conecte o Google (anexos) - conta ${meEsc(EMAIL_ANEXOS)} - para poder baixar os PDFs antes de enviar (botão "Conectar Google (anexos)" acima da tabela).`]);
    if(!localStorage.getItem('sessaoToken')) avisos.push(['danger', 'Sua sessão não tem um token de servidor válido (necessário para o envio, que agora é feito pela Edge Function). Saia e entre de novo no sistema.']);
    document.getElementById('emailAvisos').innerHTML = avisos.map(([t, m]) => `<div class="alert alert-${t} py-2 mb-2">${m}</div>`).join('');
}

// Mapeia os códigos de erro devolvidos pela Edge Function "enviar-email-
// multas-terceiros" para uma frase em português, para compor o alerta
// "O e-mail NÃO foi enviado: <mensagem>" já usado em enviarEmailPreparado().
function mensagemErroEnvio(codigo){
    const mapa = {
        sessao_invalida: 'sua sessão expirou ou é inválida. Saia e entre de novo no sistema.',
        usuario_nao_encontrado: 'seu usuário não foi encontrado no sistema. Fale com o administrador.',
        sem_acesso_rotina: 'você não tem acesso liberado à aba "Multas - Carros de Terceiros". Fale com o administrador.',
        sem_permissao_envio: 'você não tem a permissão de ENVIAR e-mail nesta aba. Peça ao administrador para liberar essa permissão.',
        conta_envio_nao_conectada: 'a conta de envio (mgrupo.adm@gmail.com) ainda não foi conectada no servidor. Fale com o administrador.',
        client_secret_nao_configurado: 'a integração do servidor com o Google ainda não foi configurada. Fale com o administrador.',
        falha_refresh_token: 'o servidor não conseguiu renovar o acesso à conta do Google. Fale com o administrador.',
        falha_envio_gmail: 'o Gmail recusou o envio da mensagem. Tente novamente ou fale com o administrador.',
        faltam_campos_obrigatorios: 'faltou alguma informação obrigatória no envio (erro interno).',
        json_invalido: 'erro interno ao preparar o envio.',
        method_not_allowed: 'erro interno ao preparar o envio.'
    };
    return mapa[codigo] || ('erro desconhecido ao enviar' + (codigo ? ' (' + codigo + ')' : '') + '.');
}

// Chama a Edge Function do Supabase que faz o envio de fato (Refresh/Access
// Token do Google ficam só no servidor - ver comentário no topo do arquivo).
// Devolve {id, threadId} no formato que o restante do código já espera
// (mesmo formato que a antiga chamada direta à Gmail API devolvia).
async function enviarPelaEdgeFunction(corpo){
    const {data, error} = await supabaseClient.functions.invoke('enviar-email-multas-terceiros', {body: corpo});
    if(error){
        let codigo = null;
        try { codigo = (await error.context.json()).erro; } catch(e){}
        throw new Error(codigo ? mensagemErroEnvio(codigo) : ('falha ao chamar o servidor de envio (' + error.message + ').'));
    }
    if(!data || data.sucesso !== true){
        throw new Error(mensagemErroEnvio(data && data.erro));
    }
    return {id: data.message_id, threadId: data.thread_id};
}

async function enviarEmailPreparado(){

    // Login Google só é necessário para os ANEXOS (Drive, alugarveiculos@gmail.com)
    // - o popup só abre se for logo após o clique. O envio (Gmail,
    // mgrupo.adm@gmail.com) não usa mais login Google no navegador: é feito
    // pela Edge Function "enviar-email-multas-terceiros", que usa o Refresh
    // Token guardado no servidor. Por isso o único pré-requisito de sessão
    // aqui é ter um token de login válido (sessaoToken).
    const sessaoToken = localStorage.getItem('sessaoToken');
    if(!sessaoToken){
        alert('O e-mail NÃO foi enviado: sua sessão não tem um token de servidor válido. Saia e entre de novo no sistema e tente novamente.');
        return;
    }
    if(!(googleToken && googleToken.expira_em > Date.now() + 60000)){
        try {
            await obterTokenGoogle();
        } catch(e){
            alert('O e-mail NÃO foi enviado: ' + e.message);
            return;
        }
    }

    const para = separarEmails(document.getElementById('emailPara').value);
    const cc = separarEmails(document.getElementById('emailCc').value);
    const assunto = document.getElementById('emailAssunto').value.trim();
    const texto = document.getElementById('emailTexto').value;
    const anexosSel = envioAtual.anexos.filter(a => a.incluir);
    const hoje = meDataLocalIso();

    const invalidos = [...para, ...cc].filter(e => !emailValidoMe(e));
    if(para.length === 0){ alert('Informe pelo menos um destinatário.'); return; }
    if(invalidos.length){ alert('E-mail(s) inválido(s): ' + invalidos.join(', ')); return; }
    if(!assunto){ alert('Informe o assunto.'); return; }
    if(!texto.trim()){ alert('A mensagem está vazia.'); return; }
    if(envioAtual.itens.some(i => !i.naoIdentificacao && !i.prazo) && !confirm('Há infração sem prazo definido. Enviar assim mesmo?')) return;
    if(envioAtual.itens.some(i => prazoJaPassou(i.prazo, hoje)) && !confirm('Há prazo que já passou. Enviar assim mesmo, sem ajustar?')) return;
    if(anexosSel.length === 0 && !confirm('Nenhum documento será anexado. Enviar assim mesmo?')) return;
    const total = anexosSel.reduce((s, a) => s + (Number(a.tamanho) || 0), 0);
    if(total > LIMITE_ANEXOS_BYTES){ alert('Os anexos passam de 18 MB (com a codificação do e-mail, chegaria ao limite de 25 MB do Gmail). Desmarque algum ou envie em e-mails separados.'); return; }
    if(anexosSel.length && !confirm('Confirma o envio com estes anexos?\n\n' + anexosSel.map(a => '• ' + a.nomeEmail).join('\n'))) return;

    const btn = document.getElementById('btnEnviarEmail');
    const status = document.getElementById('emailStatus');
    btn.disabled = true;

    let enviado = null;
    try {
        status.textContent = 'Conectando ao Google (anexos)...';
        await obterTokenGoogle();
        status.textContent = 'Baixando os anexos do Drive...';
        const arquivos = [];
        for(const a of anexosSel){
            const blob = await driveBaixar(a.drive_file_id);
            arquivos.push({nome: a.nomeEmail, bytes: new Uint8Array(await blob.arrayBuffer())});
        }
        status.textContent = 'Enviando pelo Gmail (pelo servidor)...';
        const mime = montarMime({de: EMAIL_REMETENTE, nomeDe: NOME_REMETENTE, para, cc, assunto, texto, anexos: arquivos});
        enviado = await enviarPelaEdgeFunction({
            sessao_token: sessaoToken,
            raw: base64Url(mime),
            destinatarios: para,
            assunto,
            multa_ids: envioAtual.multaIds
        });
    } catch(e){
        // Falhou antes da confirmação do Gmail: NADA é registrado.
        btn.disabled = false;
        status.textContent = '';
        alert('O e-mail NÃO foi enviado: ' + e.message);
        return;
    }

    const registro = {
        enviado_em: new Date().toISOString(),
        data_envio: hoje,
        remetente: EMAIL_REMETENTE,
        destinatarios: para,
        cc,
        assunto,
        mensagem: texto,
        multa_ids: envioAtual.multaIds,
        itens: envioAtual.itens.map(i => ({multa_id: i.multa_id, placa: i.placa, infracao: i.infracao, valor: i.valor, data_limite: i.data_limite, prazo: i.prazo})),
        anexos: anexosSel.map(a => ({anexo_id: a.id, multa_id: a.multa_id, requerimento_id: a.requerimento_id || null, requerimento_tipo: a.requerimento_tipo || null, nome: a.nomeEmail, nome_original: a.nome_arquivo, drive_file_id: a.drive_file_id, tamanho: a.tamanho})),
        empresa_id: envioAtual.empresa ? envioAtual.empresa.id : null,
        empresa_nome: envioAtual.empresa ? envioAtual.empresa.nome : null,
        gmail_message_id: enviado.id,
        gmail_thread_id: enviado.threadId || null,
        reenvio_de: envioAtual.reenvioDe,
        usuario: localStorage.getItem('usuarioLogado') || null
    };

    await registrarEnvio(registro);

}

// Grava o histórico + Data Email (uma transação no banco). Se falhar, o
// e-mail JÁ FOI enviado - oferece tentar registrar de novo, sem reenviar.
async function registrarEnvio(registro){
    const status = document.getElementById('emailStatus');
    if(status) status.textContent = 'Registrando o envio...';
    const {error} = await supabaseClient.rpc('registrar_email_multas_terceiros', {p: registro});
    if(error){
        if(confirm(`O e-mail FOI ENVIADO pelo Gmail (id ${registro.gmail_message_id}), mas não foi possível registrar no sistema: ${error.message}\n\nTentar registrar de novo? (não reenvia o e-mail)`)){
            return registrarEnvio(registro);
        }
        alert('Envio não registrado no sistema. Anote: e-mail enviado em ' + new Date(registro.enviado_em).toLocaleString('pt-BR') + ' para ' + registro.destinatarios.join(', ') + '.');
        return;
    }
    esconderModal(document.getElementById('modalEmailMulta'));
    multasSelecionadas.clear();
    invalidarRelatorioGerado();
    await carregar();
    alert(`E-mail enviado para ${registro.destinatarios.join(', ')} e registrado (Data Email = ${meFmtData(registro.data_envio)}).`);
}

// ====================================================================== histórico

function abrirHistoricoEmails(multaId){
    if(!exigirRecursosEmail()) return;
    const m = multaPorId(multaId) || {};
    const envios = emailsPorMulta.get(multaId) || [];
    const el = garantirModal('modalHistoricoEmails', 'modal-xl');
    el.querySelector('.modal-content').innerHTML = `
        <div class="modal-header">
            <h5 class="modal-title"><i class="bi bi-clock-history"></i> E-mails enviados – multa #${m.id ?? ''} ${meEsc(m.numero_auto || '')} ${m.veiculos_terceiros?.placa ? '(' + meEsc(m.veiculos_terceiros.placa) + ')' : ''}</h5>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
        </div>
        <div class="modal-body">
            ${envios.length === 0 ? '<p class="text-muted">Nenhum e-mail enviado para esta multa.</p>' : envios.map((e, idx) => `
            <div class="border rounded p-2 mb-2">
                <div class="d-flex flex-wrap justify-content-between gap-2">
                    <div><strong>${new Date(e.enviado_em).toLocaleDateString('pt-BR')} às ${new Date(e.enviado_em).toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'})}</strong>
                        ${idx === 0 ? '<span class="badge bg-success ms-1">mais recente</span>' : ''}
                        ${e.reenvio_de ? '<span class="badge bg-secondary ms-1">reenvio</span>' : ''}
                        ${(e.multa_ids || []).length > 1 ? `<span class="badge bg-info text-dark ms-1">${e.multa_ids.length} multas no mesmo e-mail</span>` : ''}</div>
                    <div class="small text-muted">${e.usuario ? 'por ' + meEsc(e.usuario) : ''}</div>
                </div>
                <div class="small"><b>Para:</b> ${meEsc((e.destinatarios || []).join(', '))}${(e.cc || []).length ? ' &nbsp; <b>Cc:</b> ' + meEsc(e.cc.join(', ')) : ''}</div>
                ${e.empresa_nome ? `<div class="small"><b>Proprietário:</b> ${meEsc(e.empresa_nome)}</div>` : ''}
                <div class="small"><b>Assunto:</b> ${meEsc(e.assunto)}</div>
                <div class="small"><b>Documentos:</b> ${(e.anexos || []).map(a => meEsc(a.nome)).join(', ') || 'nenhum'}</div>
                <details class="small mt-1"><summary>Mensagem</summary><pre class="mb-0 mt-1" style="white-space:pre-wrap;font-family:inherit">${meEsc(e.mensagem)}</pre></details>
            </div>`).join('')}
        </div>
        <div class="modal-footer">
            <button class="btn btn-outline-secondary" data-bs-dismiss="modal">Fechar</button>
            ${envios.length ? `<button class="btn btn-outline-primary" onclick="reenviarEmail(${envios[0].id}, ${multaId}, true)"><i class="bi bi-arrow-repeat"></i> Reenviar (mesmas multas e destinatários)</button>` : ''}
            <button class="btn btn-primary" onclick="reenviarEmail(null, ${multaId}, false)"><i class="bi bi-envelope"></i> Novo e-mail desta multa</button>
        </div>`;
    mostrarModal(el);
}

function reenviarEmail(emailId, multaId, mesmoEnvio){
    const elHist = document.getElementById('modalHistoricoEmails');
    esconderModal(elHist);
    const envio = emailId ? (emailsPorMulta.get(multaId) || []).find(e => e.id === emailId) : null;
    const abrir = () => {
        if(mesmoEnvio && envio){
            const ids = (envio.multa_ids || []).map(Number).filter(id => multaPorId(id));
            prepararEmail(ids.length ? ids : [multaId], envio);
        } else {
            prepararEmail([multaId]);
        }
    };
    if(elHist && elHist.classList.contains('show')) elHist.addEventListener('hidden.bs.modal', abrir, {once: true});
    else abrir();
}

// Exporta as funções puras para os testes em Node (no navegador não faz nada).
if(typeof module !== 'undefined' && module.exports){
    module.exports = {calcularPrazoIndicacao, prazoJaPassou, meDataLocalIso, meSomarDias, meFmtData, meFmtValor, separarEmails, emailValidoMe,
        empresaResponsavelNaData, montarAssuntoEmail, montarTextoEmail, nomesAnexosEmail, montarMime, codificarCabecalho, arquivoEhPdf, ehInfracaoNaoIdentificacao};
}
