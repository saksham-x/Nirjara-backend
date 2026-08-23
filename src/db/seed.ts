import { BlogStatus, Role } from '../constants/enums.js';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { BlogModel, UserModel } from '../models/index.js';
import { syncAllIndexes } from './indexes.js';
import { hashPassword } from '../utils/password.js';
import { estimateReadMinutes, slugify } from '../utils/slug.js';

const ADMIN_EMAIL = process.env['SEED_ADMIN_EMAIL'] ?? 'admin@nirjarabeauty.com';
const ADMIN_PASSWORD = process.env['SEED_ADMIN_PASSWORD'];

const samplePosts = [
  {
    title: 'Five Bridal Skin Prep Steps to Start Three Months Out',
    excerpt:
      'The work that makes bridal makeup sit well happens long before the wedding morning. Here is the schedule we give every bride at Nirjara.',
    content:
      'Bridal skin preparation is a season, not an appointment. Starting twelve weeks out gives the skin time to respond to treatment, settle, and recover from anything that does not agree with it.\n\nWeek twelve to eight is for assessment and consistency: a simple routine, daily sunscreen, and no new actives. Week eight to four is when we introduce targeted treatments — gentle exfoliation, hydration facials, and any brightening work. The final four weeks are for maintenance only. Nothing new goes on the skin in the last fortnight, because a reaction has nowhere to hide.\n\nThe most common mistake we see is a facial booked three days before the wedding. Skin needs at least a week to settle after any treatment that touches the barrier.',
    category: 'Bridal',
    tags: ['bridal', 'skincare', 'preparation'],
    status: BlogStatus.PUBLISHED,
  },
  {
    title: 'What a Beauty Academy Course Actually Covers',
    excerpt:
      'Prospective students ask what fills the hours of a three-month course. Here is an honest breakdown of the syllabus and the practice hours behind it.',
    content:
      'A professional beauty course is mostly repetition, and the syllabus exists to make that repetition purposeful.\n\nThe first month is fundamentals: sanitation, skin and hair anatomy, product chemistry, and client consultation. Students who skip consultation training struggle later, because most complaints trace back to a conversation that did not happen rather than a technique that failed.\n\nThe second month moves to supervised practice on models, and the third to speed, consistency and portfolio work. By graduation a student should be able to complete a full service inside a commercial time window, not just correctly.\n\nCertification matters less than the portfolio and the hours behind it — but both help when applying for a first salon position.',
    category: 'Academy',
    tags: ['academy', 'training', 'career'],
    status: BlogStatus.PUBLISHED,
  },
  {
    title: 'Monsoon Hair Care for Kathmandu Humidity',
    excerpt:
      'Draft — notes on frizz management, scalp health and the wash frequency question during the Kathmandu monsoon.',
    content:
      'Humidity does not damage hair on its own; it changes how the hair shaft absorbs moisture, which is what produces frizz in wavy and curly textures.\n\nThis post is still in progress. Sections planned: scalp buildup during high humidity, realistic wash frequency, why heavy oils backfire in monsoon, and three styling approaches that hold.',
    category: 'Hair Care',
    tags: ['hair', 'monsoon', 'seasonal'],
    status: BlogStatus.DRAFT,
  },
];

const main = async (): Promise<void> => {
  if (!ADMIN_PASSWORD) {
    throw new Error(
      'SEED_ADMIN_PASSWORD is required. Run: SEED_ADMIN_PASSWORD="YourStrongPassword1" npm run db:seed',
    );
  }

  if (ADMIN_PASSWORD.length < 12) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 12 characters');
  }

  await connectDatabase();

  // Indexes are what enforce slug/email uniqueness, so build them before writing.
  await syncAllIndexes();

  const admin = await UserModel.findOneAndUpdate(
    { email: ADMIN_EMAIL },
    {
      $setOnInsert: {
        email: ADMIN_EMAIL,
        name: 'Nirjara Admin',
        passwordHash: await hashPassword(ADMIN_PASSWORD),
        role: Role.ADMIN,
        isActive: true,
      },
    },
    { upsert: true, new: true },
  )
    .lean()
    .exec();

  if (!admin) throw new Error('Failed to create the admin user');

  console.log(`Admin ready: ${admin.email}`);

  for (const post of samplePosts) {
    const slug = slugify(post.title);

    await BlogModel.findOneAndUpdate(
      { slug },
      {
        $setOnInsert: {
          ...post,
          slug,
          coverImage: null,
          readMinutes: estimateReadMinutes(post.content),
          viewCount: 0,
          publishedAt: post.status === BlogStatus.PUBLISHED ? new Date() : null,
          author: admin._id,
        },
      },
      { upsert: true, new: true },
    )
      .lean()
      .exec();

    console.log(`Blog ready: ${slug}`);
  }
};

main()
  .then(() => disconnectDatabase())
  .catch(async (error: unknown) => {
    console.error(error);
    await disconnectDatabase().catch(() => undefined);
    process.exit(1);
  });
