// Step 1: POST /authenticate 的 Request Body
export interface AuthRequest {
    unique_id: string;
    display_name: string;
}

// Step 1: POST /authenticate 的 Response
export interface AuthResponse {
    id: string;
    redirect_url: string;
    type: 'register' | 'login';
}

// Step 3: 前端發給廠商的追蹤資料 (Payload)
export interface DomainTrackerPayload {
    domain: string;
}

export interface TrackerResponse {
    code: number;
    message: string;
    data?: any;
}

// 所有請求必須帶有的自定義 Headers
export interface HMACHeaders {
    'X-Client-ID': string;
    'X-Timestamp': string;
    'X-Nonce': string;
    'X-Signature': string;
    'Content-Type': 'application/json';
}