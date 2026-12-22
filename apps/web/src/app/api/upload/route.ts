import { NextRequest, NextResponse } from 'next/server';
import { SERVER_API_URL } from '@/lib/server-api';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get('file') as File;
    const scope = String(formData.get('scope') || '');
    
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: 'No file received.' }, { status: 400 });
    }
    if (!ALLOWED_TYPES.has(file.type) || !/\.(jpe?g|png|webp)$/i.test(file.name)) {
      return NextResponse.json({ error: 'Only JPG, PNG, and WebP images are supported.' }, { status: 400 });
    }
    if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: 'Images must be smaller than 5 MB.' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const authorization = req.headers.get('authorization') || '';
    const cookie = req.headers.get('cookie') || '';
    // The API refuses a signed-in request that does not say which site it came from. Pass on what
    // the browser said, so a photo sent from another site is still refused.
    const origin = req.headers.get('origin') || '';
    const fetchSite = req.headers.get('sec-fetch-site') || '';
    const response = await fetch(SERVER_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization ? { authorization } : {}),
        ...(cookie ? { cookie } : {}),
        ...(origin ? { origin } : {}),
        ...(fetchSite ? { 'sec-fetch-site': fetchSite } : {}),
      },
      body: JSON.stringify({
        query: `
          mutation UploadStoredAsset($filename: String!, $contentBase64: String!, $scope: String) {
            uploadStoredAsset(filename: $filename, contentBase64: $contentBase64, scope: $scope) {
              id
              result
            }
          }
        `,
        variables: {
          filename: file.name,
          contentBase64: buffer.toString('base64'),
          scope,
        },
      }),
    });
    const json = await response.json();
    if (!response.ok || json.errors?.length) {
      const reason = String(json.errors?.[0]?.message || json.error || 'Upload failed.');
      const refused = response.status === 403 || /login required|session expired|disabled|restricted/i.test(reason);
      console.error('[UploadPhoto]', response.status, reason);
      return NextResponse.json({ error: refused ? 'You are signed out or not allowed to add this photo. Sign in again and retry.' : reason }, { status: refused ? 403 : 400 });
    }
    const result = json.data?.uploadStoredAsset?.result || {};
    
    return NextResponse.json({
      success: true,
      publicUrl: result.publicUrl,
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'The photo could not be saved. Check the connection and try again.' }, { status: 500 });
  }
}
