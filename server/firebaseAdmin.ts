import { initializeApp, getApps, App } from 'firebase-admin/app';
import { getAuth, Auth, DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, Firestore } from 'firebase-admin/firestore';
import { UserProfile } from '../types';
import { normalizeFacilityId } from '../utils/validation';
import { serverEnv } from './env';

const { projectId, databaseId } = serverEnv.firebase;

const app: App = getApps().length > 0 ? getApps()[0] : initializeApp({
  projectId
});

export const adminAuth: Auth = getAuth(app);
export const adminDb: Firestore = getFirestore(app, databaseId);

// Track whether backend service account has IAM credentials on the Firestore database
export let isFirestoreAdminAvailable: boolean = true;

export function hasFirestoreAdminCredentials(): boolean {
  return Boolean(
    process.env.FIRESTORE_EMULATOR_HOST ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      process.env.K_SERVICE ||
      process.env.FUNCTION_NAME ||
      process.env.FUNCTION_TARGET
  );
}

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return parseInt(val.integerValue, 10);
  if ('doubleValue' in val) return parseFloat(val.doubleValue);
  if ('booleanValue' in val) return val.booleanValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) return (val.arrayValue.values || []).map(decodeFirestoreValue);
  if ('mapValue' in val) {
    const res: Record<string, any> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      res[k] = decodeFirestoreValue(v);
    }
    return res;
  }
  return null;
}

/**
 * Queries Firestore REST API using the user's authenticated Firebase ID token.
 * Runs with the caller's identity and is evaluated against firestore.rules.
 */
export async function fetchFirestoreDocWithIdToken(
  docPath: string,
  idToken?: string
): Promise<Record<string, any> | null> {
  if (!idToken || typeof idToken !== 'string') return null;
  try {
    const cleanDoc = docPath.startsWith('/') ? docPath.slice(1) : docPath;
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/${cleanDoc}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      return null;
    }

    const data = await res.json();
    if (data && data.fields) {
      const decoded: Record<string, any> = {};
      for (const [key, val] of Object.entries(data.fields)) {
        decoded[key] = decodeFirestoreValue(val);
      }
      return decoded;
    }
    return null;
  } catch {
    return null;
  }
}

export function isVerifiedEmailToken(decoded: DecodedIdToken): boolean {
  return Boolean(decoded.email && decoded.email_verified === true);
}

/**
 * Verifies a Firebase ID token sent from the client.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<DecodedIdToken> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing or invalid Firebase ID token.');
  }
  return await adminAuth.verifyIdToken(idToken);
}

/**
 * Looks up trusted supervisory role grant from /supervisors/{uid}.
 * Clients cannot write to /supervisors, preventing self-escalation to moh / county_health.
 */
export async function getTrustedSupervisorRole(
  uid: string,
  idToken?: string
): Promise<'moh' | 'county_health' | null> {
  if (idToken) {
    const doc = await fetchFirestoreDocWithIdToken(`supervisors/${uid}`, idToken);
    if (doc?.role === 'moh' || doc?.role === 'county_health') {
      return doc.role;
    }
  }
  if (isFirestoreAdminAvailable) {
    try {
      const snap = await adminDb.collection('supervisors').doc(uid).get();
      const role = snap.data()?.role;
      if (role === 'moh' || role === 'county_health') {
        return role;
      }
    } catch (err: any) {
      const isPermDenied = err.code === 7 || (err.message && err.message.includes('PERMISSION_DENIED'));
      if (isPermDenied) {
        isFirestoreAdminAvailable = false;
      }
    }
  }
  return null;
}

/**
 * Fetches user profile from Firestore authoritative store or server registry.
 * Returns null for unknown authenticated Google users so they complete onboarding
 * instead of being routed into another facility's tenant partition.
 */
export async function getUserProfileFromFirestore(
  uid: string,
  email?: string,
  idToken?: string,
  clientProfile?: Partial<UserProfile> | null
): Promise<UserProfile | null> {
  const supervisorRole = await getTrustedSupervisorRole(uid, idToken);

  // 1. Authoritative lookup via Cloud Firestore REST API using caller's verified Firebase ID token
  if (idToken) {
    const restDoc = await fetchFirestoreDocWithIdToken(`users/${uid}`, idToken);
    if (restDoc && restDoc.name && restDoc.facilityCode) {
      const resolvedRole =
        supervisorRole || (restDoc.role === 'guest' ? 'guest' : 'facility_admin');
      return {
        ...(restDoc as UserProfile),
        id: uid,
        email: email || restDoc.email,
        facilityId: normalizeFacilityId(restDoc.facilityCode),
        role: resolvedRole,
      };
    }
  }

  // 2. Try Firestore Admin SDK if backend service account IAM permissions are available
  if (isFirestoreAdminAvailable) {
    try {
      const docRef = adminDb.collection('users').doc(uid);
      const snap = await docRef.get();
      if (snap.exists) {
        const data = snap.data() as UserProfile;
        const resolvedRole =
          supervisorRole || (data.role === 'guest' ? 'guest' : 'facility_admin');
        return {
          ...data,
          id: snap.id,
          email: email || data.email,
          facilityId: normalizeFacilityId(data.facilityCode),
          role: resolvedRole,
        };
      }

      if (email) {
        const querySnap = await adminDb
          .collection('users')
          .where('email', '==', email.toLowerCase().trim())
          .limit(1)
          .get();

        if (!querySnap.empty) {
          const found = querySnap.docs[0];
          const data = found.data() as UserProfile;
          const resolvedRole =
            supervisorRole || (data.role === 'guest' ? 'guest' : 'facility_admin');
          return {
            ...data,
            id: found.id,
            facilityId: normalizeFacilityId(data.facilityCode),
            role: resolvedRole,
          };
        }
      }
    } catch (err: any) {
      const isPermDenied = err.code === 7 || (err.message && err.message.includes('PERMISSION_DENIED'));
      if (isPermDenied) {
        isFirestoreAdminAvailable = false;
      } else {
        console.warn('[FirebaseAdmin] Firestore user profile notice:', err.message);
      }
    }
  }

  // 3. Check official sample evaluator profiles catalog (never promotes arbitrary emails)
  try {
    const { PROFILES } = await import('../constants/profiles');
    const matchedProfile = PROFILES.find(
      p => p.id === uid || (email && p.email && p.email.toLowerCase() === email.toLowerCase())
    );
    if (matchedProfile) {
      return {
        ...matchedProfile,
        id: uid,
        facilityId: normalizeFacilityId(matchedProfile.facilityCode),
        role: supervisorRole || matchedProfile.role,
      };
    }
  } catch {}

  // 4. Verified client profile is only accepted if the caller matches their own uid/email AND already has a facilityCode
  // and only capped to facility_admin (unless backed by trusted /supervisors/{uid}).
  if (clientProfile && typeof clientProfile === 'object' && clientProfile.facilityCode && clientProfile.name) {
    const matchesUid = clientProfile.id === uid;
    const matchesEmail =
      Boolean(email && clientProfile.email && clientProfile.email.toLowerCase() === email.toLowerCase());
    if (matchesUid || matchesEmail) {
      const requestedRole = clientProfile.role === 'guest' ? 'guest' : 'facility_admin';
      return {
        ...(clientProfile as UserProfile),
        id: uid,
        email: email || clientProfile.email || '',
        facilityId: normalizeFacilityId(clientProfile.facilityCode),
        role: supervisorRole || requestedRole,
      };
    }
  }

  // Never synthesize a default tenant partition (e.g. MFL #14920) for unknown Google users.
  return null;
}
