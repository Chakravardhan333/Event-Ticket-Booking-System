import { PrismaClient } from "@prisma/client";

type SeedEvent = {
  code: string;
  name: string;
  venue: string;
  category: string;
  daysAhead: number;
  hour: number;
  ticketPrice: number;
  seatsAvailable: number;
  imageUrl: string;
};

const sampleEvents: SeedEvent[] = [
  {
    code: "GATH-MUSIC-01",
    name: "Afterglow: A Night of Soul",
    venue: "The Glasshouse, Portland",
    category: "music",
    daysAhead: 14,
    hour: 19,
    ticketPrice: 38,
    seatsAvailable: 180,
    imageUrl: "/images/events/music.svg",
  },
  {
    code: "GATH-MUSIC-02",
    name: "Stereo Garden Sessions",
    venue: "Riverside Amphitheater, Portland",
    category: "music",
    daysAhead: 35,
    hour: 18,
    ticketPrice: 29.5,
    seatsAvailable: 240,
    imageUrl: "/images/events/music.svg",
  },
  {
    code: "GATH-IDEAS-01",
    name: "Tomorrow, Together: Design Forum",
    venue: "Northline Studio, Seattle",
    category: "ideas",
    daysAhead: 21,
    hour: 9,
    ticketPrice: 24,
    seatsAvailable: 120,
    imageUrl: "/images/events/ideas.svg",
  },
  {
    code: "GATH-IDEAS-02",
    name: "Small Ideas, Big Futures",
    venue: "The Foundry, Denver",
    category: "ideas",
    daysAhead: 42,
    hour: 10,
    ticketPrice: 18,
    seatsAvailable: 95,
    imageUrl: "/images/events/ideas.svg",
  },
  {
    code: "GATH-SPORTS-01",
    name: "Harbor City FC vs. Redmont United",
    venue: "Cedar Park Stadium, Austin",
    category: "sports",
    daysAhead: 28,
    hour: 17,
    ticketPrice: 42,
    seatsAvailable: 320,
    imageUrl: "/images/events/sports.svg",
  },
  {
    code: "GATH-SPORTS-02",
    name: "The Night Run 10K",
    venue: "Riverside Trail, Minneapolis",
    category: "sports",
    daysAhead: 49,
    hour: 19,
    ticketPrice: 16,
    seatsAvailable: 450,
    imageUrl: "/images/events/sports.svg",
  },
  {
    code: "GATH-THEATRE-01",
    name: "The Last Lighthouse",
    venue: "Old Town Playhouse, Chicago",
    category: "theatre",
    daysAhead: 31,
    hour: 19,
    ticketPrice: 32,
    seatsAvailable: 94,
    imageUrl: "/images/events/theatre.svg",
  },
  {
    code: "GATH-THEATRE-02",
    name: "A Midsummer Night's Dream",
    venue: "The Lantern Theatre, Boston",
    category: "theatre",
    daysAhead: 56,
    hour: 20,
    ticketPrice: 35,
    seatsAvailable: 110,
    imageUrl: "/images/events/theatre.svg",
  },
  {
    code: "GATH-FESTIVAL-01",
    name: "Sunroom Weekender",
    venue: "Golden Fields, Asheville",
    category: "festival",
    daysAhead: 63,
    hour: 12,
    ticketPrice: 65,
    seatsAvailable: 500,
    imageUrl: "/images/events/festival.svg",
  },
  {
    code: "GATH-FESTIVAL-02",
    name: "Lanterns After Dark",
    venue: "Meadowlight Park, Nashville",
    category: "festival",
    daysAhead: 77,
    hour: 16,
    ticketPrice: 48,
    seatsAvailable: 350,
    imageUrl: "/images/events/festival.svg",
  },
];

function futureStart(daysAhead: number, hour: number, now: Date): Date {
  const startsAt = new Date(now);
  startsAt.setUTCDate(startsAt.getUTCDate() + daysAhead);
  startsAt.setUTCHours(hour, 0, 0, 0);
  return startsAt;
}

export async function seedEvents(prisma: PrismaClient, now = new Date()): Promise<void> {
  for (const item of sampleEvents) {
    const existing = await prisma.event.findUnique({
      where: { code: item.code },
      select: {
        startsAt: true,
        bookings: { select: { id: true }, take: 1 },
      },
    });
    const eventData = {
      name: item.name,
      venue: item.venue,
      category: item.category,
      imageUrl: item.imageUrl,
      startsAt:
        existing && (existing.startsAt > now || existing.bookings.length > 0)
          ? existing.startsAt
          : futureStart(item.daysAhead, item.hour, now),
      ticketPrice: item.ticketPrice,
      seatsAvailable: item.seatsAvailable,
    };

    await prisma.event.upsert({
      where: { code: item.code },
      create: { code: item.code, ...eventData },
      update: {
        name: item.name,
        venue: item.venue,
        category: item.category,
        imageUrl: item.imageUrl,
        ...(existing && existing.startsAt <= now && existing.bookings.length === 0
          ? { startsAt: eventData.startsAt }
          : {}),
      },
    });
  }
}
