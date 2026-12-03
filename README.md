<p align="center">
  <img src="public/assets/brand/web/kairopont-logo-3d.png" alt="Logo do KairoPont" width="450">
</p>

<h1 align="center">KairoPont</h1>
<p align="center">Registro de ponto, gestão de jornadas CLT e PJ e relatórios.</p>

<p align="center">
  <a href="https://kairoetp.github.io/KairoPont/">Acessar o portal</a> ·
  <a href="docs/GUIA_DO_PROJETO.md">Guia do projeto</a> ·
  <a href="#desenvolvimento-local">Desenvolvimento local</a> ·
  <a href="https://github.com/KairoETP">Kairo Automações</a>
</p>

---

O KairoPont organiza o registro de jornada, a consulta de históricos e a gestão de funcionários CLT e PJ. A aplicação web fica no GitHub Pages; autenticação, banco de dados e arquivos usam o Supabase. O [Guia do Projeto](docs/GUIA_DO_PROJETO.md) reúne os fluxos, regras de negócio, estrutura técnica e procedimentos de operação. A preparação para pilotos comerciais está documentada em [Comercialização e operação](docs/COMERCIALIZACAO.md), e os controles e testes de segurança em [Segurança](docs/SEGURANCA.md).

A revisão de lançamento está no [checklist do site](docs/CHECKLIST_LANCAMENTO.md): páginas públicas com metadados próprios, contato, confirmação, 404, sitemap, ícones e imagens otimizadas. O responsável pelo projeto é **Mateus de Campos Oliveira**, pessoa física. O site permanece sem Analytics ou rastreamento de visitantes. A [preparação dos pedidos ao INPI](docs/REGISTROS_INPI.md) não representa registro concedido; a adequação trabalhista foi adiada pelo responsável.

## O que você pode fazer

| Funcionário | Administrador |
| --- | --- |
| Escolher CLT ou PJ no login e registrar o próprio ponto | Acompanhar faltas, atrasos e horas extras de CLT |
| Consultar o próprio histórico | Gerenciar perfis e status de funcionários |
| Exportar folha de ponto em PDF ou Excel | Pesquisar funcionários por nome, CPF e cargo e ordenar alfabeticamente |
| Solicitar redefinição de senha pela tela de login | Distinguir CLT/PJ e ver resumo de horas PJ e extras CLT |

## Como funciona

```mermaid
flowchart LR
    A[Funcionário seleciona CLT ou PJ e entra] --> B{Tipo de vínculo}
    B -->|CLT| C[Registra entrada]
    C --> D[Intervalo fixo calculado automaticamente]
    D --> E[Registra saída]
    B -->|PJ| F[Registra entrada, saída e eventual almoço]
    E --> G[Consulta histórico e folha de ponto]
    F --> G
```

O Supabase valida o tipo de vínculo e a sequência das marcações e grava os horários oficiais no servidor, no fuso de São Paulo. Funcionários PJ registram apenas entrada e saída, com desconto automático do almoço. Funcionários CLT usam o almoço fixo nos dias úteis; em dias sem almoço previsto, jornadas acima de seis horas exigem uma pausa marcada de pelo menos uma hora antes da saída. O funcionário consulta os próprios registros e pode exportar o histórico.

### Registro e localização

A entrada e a saída são salvas no aparelho enquanto o navegador busca a localização para funcionários CLT e PJ. Com permissão, o app aceita uma leitura recente do aparelho e usa a alta precisão para melhorar resultados aproximados. A busca termina ao obter uma posição com precisão de até 100 m ou ao atingir o limite de 40 segundos. Se houver uma leitura aproximada, o app mantém a melhor posição recebida. O servidor vincula as coordenadas e a precisão à marcação correspondente. Se a captura falhar, o sistema guarda a indicação da falha. O administrador consulta a localização junto de cada horário em **Funcionários** e abre o local no mapa. A opção **Incluir localizações no relatório**, desmarcada por padrão, inclui as coordenadas na exportação para PDF e Excel. Registros antigos ou inseridos manualmente não recebem coordenadas retroativas. Horários corrigidos deixam de exibir a localização da marcação original.

### Modo offline

Entre na conta com conexão neste aparelho para preparar o acesso offline. A tela de ponto guarda as marcações no navegador e mostra quais ainda aguardam envio. Quando a internet volta, o app envia a fila automaticamente enquanto está aberto. Se estiver fechado, o envio retoma ao reabri-lo. A sincronização conserva a hora indicada pelo aparelho e registra na auditoria a hora de recebimento pelo servidor. O servidor valida a sequência, exige a declaração de deslocamento na entrada e aceita novas marcações offline por até 96 horas. Marcações vencidas devem ser encaminhadas à administração. Conflitos ficam visíveis na tela para nova tentativa. Limpar os dados do site pode apagar as marcações que ainda estão no aparelho.

Antes de publicar o frontend, aplique as migrações de localização e sincronização, incluindo `20261112113641_async_punch_location.sql` e `20261112115139_offline_punch_sync.sql`. A captura e o modo offline usam HTTPS (ou localhost em desenvolvimento). As coordenadas são informadas pelo dispositivo.

### Descanso entre jornadas

A tela de ponto mostra um aviso quando o descanso desde a última saída é inferior a 11 horas. Antes da entrada, ela mostra o horário em que as 11 horas serão completadas. Se a pessoa registrar uma entrada antes desse horário, a tela mostra o descanso efetivo.

### Jornada PJ e frequência

Na seção **Jornada PJ** da visão geral, o administrador acompanha as horas da equipe e de cada funcionário com o mesmo filtro de período dos gráficos CLT. Quando a jornada PJ passa de seis horas, o sistema desconta automaticamente uma hora de almoço. Se trabalhou direto, o prestador pode clicar em **Não almocei** e enviar a justificativa ao registrar a saída. O desconto só é retirado após aprovação em **Pedidos de almoço PJ**.

O painel de frequência filtra mês atual, mês/ano específico, últimos seis meses ou último ano; mostra os gráficos gerais primeiro e permite selecionar um funcionário CLT para ver os mesmos indicadores no mesmo período. Quando um mês específico não tem registros CLT, o painel informa que não há dados para aquele período. A folha de ponto identifica o vínculo; CLT apresenta o horário de trabalho e intervalo fixo ou marcado, enquanto PJ apresenta entrada, eventual intervalo, saída e horas computadas. O cálculo de atrasos compara a marcação com o início mais próximo entre os horários habituais do funcionário, arredondados à hora cheia; uma entrada às 13h, por exemplo, fica associada ao horário das 14h quando esse for o mais próximo. O cadastro CLT permite vários horários habituais: 06h–15h (almoço 12h–13h), 08h–17h (almoço 12h–13h) e 14h–22h52 (almoço 18h–19h). A jornada prevista é de 8h de segunda a sexta. Nos sábados após 1º de dezembro de 2026, começando em 5 de dezembro, toda jornada iniciada nesse dia conta como hora extra. Para os sábados anteriores, a previsão era de 4h. A ficha, o histórico e os PDFs apresentam esses horários habituais.

### Interface

A interface mantém os mesmos componentes e espaçamentos nos temas claro e escuro, variando a paleta de cores. O botão de tema fica acessível no cabeçalho sem exigir rolagem horizontal. A navegação e os controles são responsivos para uso equivalente em celular e computador; ícones seguem o estilo do menu, sem emojis, e as páginas evitam títulos duplicados.

### Cadastro e acesso

Na ficha do funcionário, **Editar cadastro** permite alterar nome, cargo, vínculo CLT/PJ, admissão e horários habituais, com salvamento conjunto e auditoria dos valores anteriores e novos. A opção “Contabilizar atrasos” foi retirada do formulário. Administradores também podem corrigir marcações de ponto com uma observação obrigatória, registrada na auditoria junto dos valores alterados. O período administrativo de correção e o fluxo para ajustes históricos são descritos no [Guia do Projeto](docs/GUIA_DO_PROJETO.md).

Funcionários CLT podem enviar e consultar documentos autorizados e acessar férias. Essas áreas não são exibidas para contas PJ, que usam o ponto apenas para registrar e acompanhar as horas trabalhadas. Na administração, a seção de férias da ficha também é exclusiva para CLT.

Após entrar ou reabrir o portal com uma sessão salva, administradores seguem para o Painel Admin e funcionários CLT e PJ vão para Registrar Ponto. A sessão é salva no navegador e renovada automaticamente. A opção **Sair da conta** encerra a sessão deste navegador. A recuperação de senha funciona para os três tipos de conta e direciona o usuário à página para cadastrar uma nova senha.

O cadastro cria perfis de funcionário. A atribuição do papel de administrador é feita de forma controlada no banco, nunca pelo frontend.

## Privacidade e situação atual

- As políticas RLS limitam funcionários aos próprios dados; ações administrativas exigem perfil de administrador.
- Os buckets de documentos e de fotos de perfil são privados. As fotos são acessíveis ao próprio funcionário ativo e a administradores com autenticação em duas etapas.
- A tela e o servidor validam os tipos e os limites de arquivo: documentos de até 10 MB e fotos de até 5 MB. A migração de segurança aplica essas restrições; `npm run configure:storage` permite reaplicá-las. Forneça `SUPABASE_SERVICE_ROLE_KEY` apenas no ambiente local seguro do terminal.
- Convites e e-mails de férias têm cotas persistentes por administrador e por projeto, com bloqueio antes de chamar os provedores. Perfil e notificações permitem alterar somente os campos autorizados no banco.
- O acesso é feito com e-mail e senha, com seleção do vínculo CLT/PJ validada contra o cadastro do funcionário. Administradores podem usar qualquer opção. O CPF é solicitado no cadastro e usado para identificar o funcionário, não para entrar.

O site está publicado. A URL padrão do Supabase Auth e o endereço permitido para redefinição de senha usam `https://kairoetp.github.io/KairoPont/` e `https://kairoetp.github.io/KairoPont/definir-senha`. Contas administrativas precisam cadastrar um aplicativo autenticador no portal e confirmar o segundo fator ao iniciar uma sessão administrativa. Antes do uso operacional, confirme a entrega de e-mails do Auth. Os limites e tipos do Storage foram aplicados ao ambiente atual em 8 de novembro de 2026.

## Desenvolvimento local

Requer Node.js 18 ou superior, npm e acesso ao projeto Supabase `KairoPont`.

```bash
npm install
cp .env.example .env
```

Preencha `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` no `.env` local com os valores públicos do projeto. Guarde o `.env` e as chaves privilegiadas fora do GitHub.

```bash
npm run dev
```

### Testes

| Comando | O que verifica |
| --- | --- |
| `npm test` | Cálculos de jornada, datas, escalas, CPF e validação das requisições. |
| `npm run test:edge` | Autorização, cotas e serviços com provedores simulados. |
| `npm run check:edge` | Tipos das funções do Supabase. |

Os testes de permissões e RLS em `supabase/tests/security.sql` desfazem os dados de teste ao terminar.

## Banco e publicação

As migrações devem ser aplicadas na ordem em que estão nomeadas em [`supabase/migrations`](supabase/migrations). O workflow [Publicar no GitHub Pages](.github/workflows/pages.yml) constrói e publica a branch `main`. As variáveis de build são configuradas no GitHub em **Settings → Secrets and variables → Actions → Variables**.

As instruções de configuração estão descritas nas migrações SQL, no workflow e nas variáveis do repositório.

## Suporte

A central de ajuda em `/suporte` reúne orientações públicas e abre um chamado ao clicar em **Buscar orientação**. Somente contas com **Acesso ao suporte**, sendo administradoras ou não, consultam os pedidos em **Atendimentos**. A resposta é por e-mail, com destinatário, protocolo e problema completo preenchidos no rascunho; no portal o operador acompanha e atualiza o status. Administradores concedem o acesso em **Funcionários → Editar cadastro**. O contato de suporte é **mcoliveira@kairoautomacoes.com.br**; os avisos automáticos dependem da chave Resend e de um remetente verificado. A IA permanece desligada. Consulte [Suporte](docs/SUPORTE.md) para configuração, limites e testes.
