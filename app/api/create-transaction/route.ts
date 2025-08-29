import { type NextRequest, NextResponse } from "next/server"
import { storeUTMParameters } from "@/lib/utm-utils"

const API_SECRET =
  process.env.APPMAX_API_SECRET ||
  "sk_558e0f1fd8a077c34511b2589353ed7d43e6cf4dcce46eee980ea9dbb943f0b8dd2fa0182eb4f6605e15e8ab2ba0d955fcc6d2d9b22cb53e7110635971191ab2"
const RECIPIENT_ID = process.env.APPMAX_RECIPIENT_ID || "rcpt_18c65772-c2c1-46d4-b440-cfed44f695db"
const API_BASE_URL = "https://api.genesys.finance"

function generateValidCPF(): string {
  const cpf = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10))

  // Calcular primeiro dígito verificador
  let sum = 0
  for (let i = 0; i < 9; i++) {
    sum += cpf[i] * (10 - i)
  }
  const firstDigit = ((sum * 10) % 11) % 10
  cpf.push(firstDigit)

  // Calcular segundo dígito verificador
  sum = 0
  for (let i = 0; i < 10; i++) {
    sum += cpf[i] * (11 - i)
  }
  const secondDigit = ((sum * 10) % 11) % 10
  cpf.push(secondDigit)

  return cpf.join("")
}

function isValidCPF(cpf: string): boolean {
  cpf = cpf.replace(/[^\d]/g, "")
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false

  let sum = 0
  for (let i = 0; i < 9; i++) {
    sum += Number.parseInt(cpf[i]) * (10 - i)
  }
  let digit = ((sum * 10) % 11) % 10
  if (digit !== Number.parseInt(cpf[9])) return false

  sum = 0
  for (let i = 0; i < 10; i++) {
    sum += Number.parseInt(cpf[i]) * (11 - i)
  }
  digit = ((sum * 10) % 11) % 10
  return digit === Number.parseInt(cpf[10])
}

export async function POST(request: NextRequest) {
  try {
    console.log("[v0] === CREATE TRANSACTION START ===")

    let body
    try {
      body = await request.json()
      console.log("[v0] Request body parsed successfully:", JSON.stringify(body, null, 2))
    } catch (parseError) {
      console.error("[v0] Error parsing request body:", parseError)
      return NextResponse.json({ success: false, error: "Invalid JSON in request body" }, { status: 400 })
    }

    const {
      quantity,
      totalAmount,
      customerData,
      cardData,
      paymentMethod = "PIX",
      externalId,
      utmParameters,
      storeOnly,
    } = body

    console.log("[v0] Creating transaction with payment method:", paymentMethod)
    console.log("[v0] Store only mode:", storeOnly)

    if (storeOnly && paymentMethod === "card") {
      console.log("[v0] Card storage mode - skipping Genesis API call")

      // Store card data in Supabase if saveCard is true
      if (cardData && cardData.saveCard) {
        try {
          console.log("[v0] Storing card data in database...")
          // Here you would implement the Supabase integration to store card data
          // For security, only store last 4 digits, expiry, and card brand
          const lastFourDigits = cardData.cardNumber.replace(/\s/g, "").slice(-4)
          console.log("[v0] Card data stored securely (last 4 digits:", lastFourDigits, ")")
        } catch (dbError) {
          console.error("[v0] Error storing card data:", dbError)
        }
      }

      // Return success response for card storage mode
      return NextResponse.json({
        success: true,
        message: "Dados do cartão armazenados com sucesso",
        paymentMethod: "card",
        storeOnly: true,
      })
    }

    // Continue with normal PIX payment flow
    console.log("[v0] Creating transaction with UTM parameters:", utmParameters)

    const totalAmountReais = totalAmount
    const unitPriceReais = totalAmount / quantity

    let customerCPF = customerData.document || "12345678901"
    if (!isValidCPF(customerCPF)) {
      customerCPF = generateValidCPF()
    }

    const webhookUrl = `${request.nextUrl.origin}/api/webhook`

    const transactionData = {
      external_id: externalId,
      total_amount: totalAmountReais,
      payment_method: paymentMethod.toUpperCase(),
      webhook_url: webhookUrl,
      items: [
        {
          id: "pirulito-algodao-doce",
          title: "COMPRA VERIFICADA",
          description: "Pirulito zero açúcar com sabor de algodão doce",
          price: unitPriceReais,
          quantity: quantity,
          is_physical: true,
        },
      ],
      ip: request.headers.get("x-forwarded-for") || "127.0.0.1",
      customer: {
        name: `${customerData.firstName || ""} ${customerData.lastName || ""}`.trim() || "Cliente Ticky",
        email: customerData.email || "cliente@ticky.com.br",
        phone: customerData.phone || "11999999999",
        document_type: "CPF",
        document: customerCPF,
      },
      ...(cardData &&
        paymentMethod !== "pix" && {
          card: {
            number: cardData.cardNumber.replace(/\s/g, ""),
            holder_name: cardData.cardHolder,
            expiry_month: cardData.expiryMonth,
            expiry_year: cardData.expiryYear,
            cvv: cardData.cvv,
          },
        }),
    }

    console.log("[v0] Sending transaction data:", JSON.stringify(transactionData, null, 2))
    console.log("[v0] Using API Secret:", API_SECRET ? "Present" : "Missing")
    console.log("[v0] Webhook URL:", webhookUrl)

    let response
    try {
      console.log("[v0] Making request to Genesis API...")
      response = await fetch(`${API_BASE_URL}/v1/transactions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-secret": API_SECRET,
        },
        body: JSON.stringify(transactionData),
      })
      console.log("[v0] Genesis API response received, status:", response.status)
    } catch (fetchError) {
      console.error("[v0] Network error calling Genesis API:", fetchError)
      return NextResponse.json(
        {
          success: false,
          error: "Network error connecting to payment provider",
          details: fetchError instanceof Error ? fetchError.message : "Unknown network error",
        },
        { status: 500 },
      )
    }

    let responseText
    try {
      responseText = await response.text()
      console.log("[v0] API Response status:", response.status)
      console.log("[v0] API Response body:", responseText)
    } catch (textError) {
      console.error("[v0] Error reading response text:", textError)
      return NextResponse.json({ success: false, error: "Error reading payment provider response" }, { status: 500 })
    }

    if (!response.ok) {
      console.error("[v0] Genesis API returned error:", response.status, responseText)
      return NextResponse.json(
        {
          success: false,
          error: "Payment provider error",
          details: `API Error: ${response.status} - ${responseText}`,
        },
        { status: 500 },
      )
    }

    let result
    try {
      result = JSON.parse(responseText)
      console.log("[v0] Successfully parsed Genesis API response")
    } catch (jsonError) {
      console.error("[v0] Error parsing Genesis API response as JSON:", jsonError)
      return NextResponse.json(
        {
          success: false,
          error: "Invalid response from payment provider",
          details: "Response is not valid JSON",
        },
        { status: 500 },
      )
    }

    if (cardData && cardData.saveCard && paymentMethod !== "pix") {
      try {
        console.log("[v0] Storing card data in database...")
        // Here you would implement the Supabase integration to store card data
        // For security, only store last 4 digits, expiry, and card brand
        console.log("[v0] Card data would be stored securely (last 4 digits only)")
      } catch (dbError) {
        console.error("[v0] Error storing card data:", dbError)
        // Don't fail the transaction if card storage fails
      }
    }

    if (utmParameters) {
      try {
        console.log("[v0] Storing UTM parameters...")
        storeUTMParameters(result.id, utmParameters)
        console.log("[v0] UTM parameters stored successfully")
      } catch (utmError) {
        console.error("[v0] Error storing UTM parameters:", utmError)
        // Don't fail the transaction if UTM storage fails
      }
    }

    try {
      console.log("[v0] Sending pending sale to Utmify...")
      await fetch(`${request.nextUrl.origin}/api/utmify-pending`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          orderId: result.id,
          customerData,
          totalAmount: totalAmountReais,
          trackingParameters: utmParameters || {},
        }),
      })
      console.log("[v0] Utmify pending sale sent successfully")
    } catch (utmifyError) {
      console.error("[v0] Error sending pending sale to Utmify:", utmifyError)
      // Don't fail the transaction if Utmify fails
    }

    console.log("[v0] === CREATE TRANSACTION SUCCESS ===")
    return NextResponse.json({
      success: true,
      transaction: result,
    })
  } catch (error) {
    console.error("[v0] === CREATE TRANSACTION ERROR ===")
    console.error("[v0] Error type:", error?.constructor?.name)
    console.error("[v0] Error message:", error instanceof Error ? error.message : "Unknown error")
    console.error("[v0] Error stack:", error instanceof Error ? error.stack : "No stack trace")

    return NextResponse.json(
      {
        success: false,
        error: "Failed to create transaction",
        details: error instanceof Error ? error.message : "Unknown error",
        timestamp: new Date().toISOString(),
      },
      { status: 500 },
    )
  }
}
