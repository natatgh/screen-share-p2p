# Desempenho e validação — Desktop 0.3.0

## O que mudou

- Oferta/ICE esperam assinatura do canal; a fila expira em 10 segundos, limita 128 mensagens e verifica o ACK do servidor (não é confirmação do espectador).
- O transmissor reinicia ICE após falha ou cinco segundos desconectado. Duas tentativas de 12 segundos sem conexão levam à recriação do peer. Sair da sala ou parar cancela as tentativas. O receptor reaproveita seu peer para uma renegociação, e ignora candidatos com ufrag antigo. Não há mudança no envelope offer/answer/ice/stop.
- Pressão persistente de CPU pode reduzir a captura de origem para todos; congestionamento do espectador reduz apenas seu envio. Dados ausentes não contam como estabilidade. O ajuste manual continua sendo o teto.
- A capacidade de upload por conexão não é a capacidade total do PC. O campo Upload total é opcional: se preenchido, reserva 20% para áudio/retransmissões e divide o restante entre os espectadores conectados. Sem limite explícito, o próprio WebRTC respeita a estimativa de cada transporte dentro dos tetos do perfil; não inventamos uma medição de upload global.
- O áudio usa um buffer circular fixo de 200 ms, sem arrays crescentes na thread de áudio. A reprodução espera 60 ms de reserva no início e depois de cada falta. Em transbordamento descarta amostras antigas; falta de áudio gera silêncio. O relatório mostra buffer, descartes e underruns. A cópia redundante no renderer foi removida.

## Diagnóstico

O painel mostra captura/codificação/exibição, codec, bitrate, RTT e limitação. A exibição usa requestVideoFrameCallback quando há um player visível; transmissões sem player podem não ter esse dado. CPU é a soma dos processos Electron e pode variar conforme a contabilização do Windows. Memória é working set dos processos, não memória exclusiva. GPU não é medida.

Exportar diagnóstico salva localmente até 150 amostras, em intervalos de dois segundos (cerca de cinco minutos). O JSON tem schemaVersion 1, perfil solicitado, estado e métricas anônimas por direção; inclui CPU/memória e áudio no Desktop. Não contém sala, ID de pessoa, título da janela, SDP, ICE ou mídia. Não é enviado ao Supabase.

## Comparação no Windows 11

1. Registrar modelo de CPU/GPU, versão do app e upload disponível separadamente.
2. Repetir a mesma cena com movimento durante dois minutos em 720p/30 e 1080p/30, com 1, 2 e 3 espectadores. Também testar uma cena de texto.
3. Exportar relatórios do transmissor e de um espectador. Comparar FPS de captura, codificação e exibição, tempo por quadro, congelamentos e upload total.
4. Meta para qualificar 1080p/30: >=27 FPS codificados/exibidos em pelo menos 90% das amostras válidas após aquecimento, e nenhum congelamento >1 segundo no teste. Isso é critério de teste, não garantia em qualquer PC/rede.
5. No diagnóstico, comparar Automático, H.264 e VP9. A seleção é uma preferência: browsers sem suporte mantêm o fallback. Confirmar o codec efetivamente negociado nos detalhes. Não trocar o padrão global até obter >=15% de ganho em CPU ou banda, sem regressão de FPS/congelamentos ou nitidez.
6. Testar aplicativo comum, jogo, navegador e monitor; dois aplicativos tocando som simultaneamente; somente a árvore do processo escolhido deve transmitir áudio. Monitor com áudio ligado deve transmitir ambos os aplicativos, mas não o som reproduzido pelo próprio Lumen; com áudio desligado, transmitir somente vídeo. Janelas do mesmo processo podem ter áudio combinado. Testar parada, falha do auxiliar e troca de fonte.

O teste Playwright usa uma fonte sintética em movimento com três navegadores receptores e exercita offer/answer, ICE restart por injeção de falha, mudança de qualidade/codec, reconexão da sinalização e parada. Ele não mede captura de jogo, aceleração GPU, áudio WASAPI real ou qualidade visual perceptual. Esses testes permanecem manuais no Windows 11.

## Limite do P2P

Três espectadores continuam exigindo três envios. A otimização não elimina o limite físico de CPU/upload. Sem TURN, redes restritas ainda podem não conectar. Se a meta continuar inviável após comparação real, a próxima decisão é uma SFU; nenhum servidor de mídia ou porta foi configurado nesta etapa.

## Simulação de 1 a 4 espectadores

`npm run bench:viewers -- 1080 30 balanced` mede um transmissor com 1 a 4 espectadores locais, usando o código real de qualidade e adaptação. Argumentos: resolução, FPS, modo e codec. `BENCH_CHANNEL=msedge` usa o navegador instalado.

Resultado em Ryzen 5 5500, Edge 159, cena sintética, oito segundos medidos por linha:

| Perfil | Espectadores | FPS recebido | Upload total | ms por quadro | CPU da máquina |
|---|---|---|---|---|---|
| 1080p30 Equilibrado | 1 | 30,0 | 4,9 Mb/s | 6,1 | 26% |
| 1080p30 Equilibrado | 2 | 30,1 | 9,9 Mb/s | 8,1 | 32% |
| 1080p30 Equilibrado | 3 | 29,8 | 14,7 Mb/s | 11,9 | 55% |
| 1080p30 Equilibrado | 4 | 29,8 | 19,3 Mb/s | 15,3 | 62% |
| 1080p60 Fluido | 1 | 55,8 | 6,6 Mb/s | 2,9 | 24% |
| 1080p60 Fluido | 2 | 57,0 | 13,5 Mb/s | 5,6 | 26% |
| 1080p60 Fluido | 3 | 55,0 | 20,2 Mb/s | 5,9 | 30% |
| 1080p60 Fluido | 4 | 55,8 | 25,4 Mb/s | 6,0 | 40% |

A CPU inclui a decodificação dos espectadores na mesma máquina. Não há rede real, jogo ou captura de tela. Em 1080p60 a medição cobre só a rampa inicial, na qual o navegador ainda enviava 480x270 a 640x360. Upload é o limite mais provável: compare a coluna com o upload real antes de considerar uma SFU.
