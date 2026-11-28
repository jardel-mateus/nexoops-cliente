# NexoOps (versão cliente)

Primeira versão do NexoOps, que desenvolvi em dupla com João Matheus Borba, feita sob medida para um cliente que precisava disparar promoções e atender por WhatsApp em várias regiões ao mesmo tempo. Depois ela virou a base da versão comercial, a [NexoOps Studio](https://github.com/jardel-mateus/nexoops-studio).

## Demo online

**https://nexoops-cliente-demo.onrender.com** · abre direto, sem login, com dados fictícios

O painel roda com `NEXO_DEMO=1`: as chamadas ao orquestrador são respondidas por `app/lib/demo-api.ts` com contas, conversas e campanhas inventadas. Nada é enviado de verdade. Plano gratuito do Render: a primeira abertura pode levar uns 50 segundos.

## O problema

O cliente tinha dezenas de números de WhatsApp, um por região, e fazia tudo no celular. Ele queria:

- conectar todos os números num painel só;
- mandar a mesma promoção para a lista de cada região sem disparar duas vezes para a mesma pessoa;
- ver as respostas e atender sem trocar de aparelho.

## O que foi entregue

- 66 posições regionais (`1A` a `33B`), cada uma com sessão de WhatsApp própria, conectada por QR code.
- Credenciais das sessões cifradas (AES-256-GCM) antes de salvar.
- Contatos por região com importação CSV e opt-in obrigatório.
- Campanha a partir de uma promoção escolhida num grupo, com envio em lotes de cinco, pausa, retomada e parada.
- Checkpoint no banco: se cair no meio, retoma sem reenviar. Envio com resultado incerto fica como `UNKNOWN` em vez de repetir.
- Caixa de entrada com histórico, mensagens fixadas e notificações.
- Instalação em um clique no Windows (`install.bat` / `start.bat`) usando Docker.

## Stack

Next.js e React no painel · Node.js e TypeScript no orquestrador · PostgreSQL com Prisma · Redis e BullMQ · Baileys · Docker.

## Rodando

```bash
cp .env.example .env
docker compose up -d --build
```

Ou, no Windows, `install.bat` e depois `start.bat`. Abre em `http://localhost:3000`.

Detalhes de operação: [`docs/operacao.md`](docs/operacao.md). Bugs e correções que levantei nos testes: [`docs/qa/`](docs/qa/).

## Observações

- Desenvolvido com apoio de IA. Levantamento com o cliente, regras, testes, implantação e suporte ficaram comigo.
- Sem dados do cliente, chaves ou sessões reais neste repositório.

---
Jardel Mateus · [LinkedIn](https://linkedin.com/in/jardel-mateus-67a88a125)
