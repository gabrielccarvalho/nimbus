import { defineMessages } from "@/lib/i18n/messages"

export const aiVideo = defineMessages({
  "en-US": {
    create: {
      title: "New AI video",
      brief: "Video brief",
      research: "Research",
      topic: "Topic",
      topicPlaceholder: "GTA 6",
      angle: "Angle (optional)",
      anglePlaceholder: "Explaining the ending of GTA 6",
      length: "Length",
      minutes: (minutes: number) => `${minutes} min`,
      freeCap: "Free videos are up to 5 minutes.",
      language: "Script language",
      next: "What happens next",
      nextBody:
        "Research looks at what's working on YouTube for this topic and suggests 3 angles. It uses one Claude pick; the first 2 re-runs are free.",
      left: (left: number, limit: number) =>
        `${left} of ${limit} AI videos left this month`,
      noLimit: "No limit on AI videos",
      noChannel:
        "Research reads YouTube with your channel's access. Connect one in",
      noChannelLink: "Settings › Connected channels",
      noneLeft: (date: string) =>
        `You've used this month's AI videos. They come back on ${date}.`,
    },
  },
  "pt-BR": {
    create: {
      title: "Novo vídeo com IA",
      brief: "Briefing do vídeo",
      research: "Pesquisar",
      topic: "Tema",
      topicPlaceholder: "GTA 6",
      angle: "Ângulo (opcional)",
      anglePlaceholder: "Explicando o final de GTA 6",
      length: "Duração",
      minutes: (minutes: number) => `${minutes} min`,
      freeCap: "Vídeos no plano Grátis têm até 5 minutos.",
      language: "Idioma do roteiro",
      next: "O que acontece depois",
      nextBody:
        "A pesquisa analisa o que está funcionando no YouTube sobre o tema e sugere 3 ângulos. Usa uma escolha do Claude; as 2 primeiras repetições são grátis.",
      left: (left: number, limit: number) =>
        `${left} de ${limit} vídeos com IA restantes neste mês`,
      noLimit: "Sem limite de vídeos com IA",
      noChannel:
        "A pesquisa lê o YouTube com o acesso do seu canal. Conecte um em",
      noChannelLink: "Configurações › Canais conectados",
      noneLeft: (date: string) =>
        `Você usou os vídeos com IA deste mês. Eles voltam em ${date}.`,
    },
  },
})
