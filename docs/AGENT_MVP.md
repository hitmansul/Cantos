# IA Cantos: agente operacional v1

A página inicial e /live exibem o mesmo agente. A navegação principal contém somente agente e resultados. As rotas antigas permanecem para compatibilidade.

## Ciclo

O cron existente chama /api/cron/live-collector, que coleta, persiste, avalia e resolve os resultados de 5/10 minutos. /api/live/central retorna também a decisão do agente. A tela consulta essa mesma fonte e bloqueia sinais após falha ou 90 segundos sem atualização. Nenhuma avaliação depende de um LLM ou de nova assinatura.

Todas as partidas descobertas entram na lista. A busca detalhada de estatísticas 365Scores usa até 12 consultas em paralelo, com orçamento de seis segundos por coleta. O detalhamento de paralisações permanece limitado a 12 partidas por ciclo. Logo, listar uma partida não significa ter cobertura para recomendar escanteios nela. O modelo existente é heurístico; a interface mostra força do sinal, não probabilidade calibrada.

Expulsões são alertas visuais separados, com identidade estável por partida e contagem, baseados em estatísticas recentes de cartões vermelhos. Não alteram a pontuação de escanteios. Não há push, SMS ou WhatsApp nesta versão.

A seção de acréscimos separa quatro fatos: faixa de previsão por tempo; acréscimo anunciado; tempo jogado além dos 45 ou 90 até o apito; e ocorrências com minuto, motivo e duração somente se comprovada. Relógio 45+N/90+N, campo `extra`, minuto de cartão e horários de atualização da narração não são anúncios ou durações. Para tempos sem eventos da 365Scores, são aproveitados eventos presentes na consulta geral da API-Football quando a identidade da partida coincide.

Acréscimo anunciado só entra com campo específico de período do Sofascore disponível ou anúncio explícito na narração. No feed da 365Scores, apenas um marcador `end 1`/`end 2` com relógio de acréscimos alimenta o tempo jogado até o apito. A coleta tenta até dois jogos acompanhados que passaram de 88′ e encerraram na rodada seguinte, dentro das mesmas 12 consultas de detalhes e sem exibir jogo encerrado como ao vivo.

A faixa histórica é opt-in pelos dados: 20 jogos para ajuste e 10 mais recentes para validação, da mesma competição/tempo, eventos anteriores ao pontapé inicial do jogo-alvo e no máximo 90 dias de histórico. Exige no mínimo 8 dos 10 resultados recentes dentro de uma faixa não trivial de até oito minutos de largura. Prefere anúncios; quando só o tempo jogado passa no teste, identifica o alvo na tela e não mistura as duas séries. A faixa não é previsão de cada parada, nem probabilidade garantida. A coleta normal acumula as observações sem nova assinatura e a manutenção expira dados após 100 dias.

Bet365 internacional permanece indisponível até validar cobertura e acesso. Nenhuma odd ou país é presumido.

## Operação e validação

- Manter o cron-job.org habilitado para /api/cron/live-collector com Authorization: Bearer seguido do CRON_SECRET do deployment. Não registrar o segredo em logs ou arquivos.
- /api/live/health distingue falha do coletor, banco e falta de cobertura. O estado saudável de uma coleta não garante continuidade do agendador. O HTTP 200 do cron confirma coleta e persistência, mas a resposta JSON informa separadamente o registro e a resolução em recommendationAnalytics.
- /live-results mostra quantos sinais são mensuráveis. Compare a proporção de conclusivos antes e depois de uma alteração e não trate a taxa dos casos mensuráveis como taxa da amostra inteira.
- npm run test:live --workspace apps/web
- npm run typecheck --workspace apps/web
- npm run build --workspace apps/web

Em 20/11/2026 a produção respondeu com banco acessível e coletor sem sucesso por cerca de 41 dias. Uma chamada de verificação a /api/live/central voltou a confirmar coleta e persistência de 12 jogos. A retomada contínua do agendador ainda precisa ser comprovada.

### Piloto de acréscimos da Premier League

O piloto fica desligado sem `CANTOS_PREMIER_ADDED_TIME_COHORT` no ambiente do servidor. Não inclui dados reais no repositório, não reprocessa partidas ao abrir a tela e não altera coleta, esquema do banco ou outras ligas. Só fornece uma faixa histórica de **tempo jogado até o apito**, não o número da placa nem a duração das paradas. O histórico validado que já existe no banco continua tendo prioridade.

Configurar somente com autorização de armazenamento e uso no Cantos. O lote JSON tem `competition: "365scores:7"` (identidade interna), `target: "played"`, `availableAt` (UTC, momento real em que todos os registros já estavam disponíveis para o Cantos) e `fixtures`. Cada partida terminada tem `fixtureId` (ID 365Scores conferido), `kickoffAt` (UTC) e os números `firstHalf` e `secondHalf` do relógio no apito. Não usar números anunciados como se fossem jogados, nem retroagir `availableAt`. O piloto usa partidas dos últimos 90 dias e preserva a exigência de 20 partidas para ajuste e 10 para validação. Para desligar, remover a variável e republicar.
