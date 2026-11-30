import FeatureHost
import StoreKit

/// StoreKit 2 behind `PurchaseProvider`. Only transactions Apple's signature
/// verifies on this device are passed on; the server then asks Apple itself.
struct StoreKitPurchases: PurchaseProvider {
    enum Failure: Error {
        case unknownProduct
        case unverified
    }

    func products(ids: [String]) async throws -> [StoreProduct] {
        try await Product.products(for: ids).map { StoreProduct(id: $0.id, displayPrice: $0.displayPrice) }
    }

    func purchase(productID: String, appAccountToken: UUID) async throws -> StorePurchaseResult {
        guard let product = try await Product.products(for: [productID]).first else { throw Failure.unknownProduct }
        // The token is how the server knows whose purchase this is.
        switch try await product.purchase(options: [.appAccountToken(appAccountToken)]) {
        case let .success(.verified(transaction)): return .purchased(Self.purchase(transaction))
        case .success(.unverified): throw Failure.unverified
        case .pending: return .pending
        case .userCancelled: return .cancelled
        @unknown default: return .cancelled
        }
    }

    func unfinished() async -> [StorePurchase] {
        var found: [StorePurchase] = []
        for await case let .verified(transaction) in Transaction.unfinished { found.append(Self.purchase(transaction)) }
        return found
    }

    func current() async -> [StorePurchase] {
        var found: [StorePurchase] = []
        for await case let .verified(transaction) in Transaction.currentEntitlements { found.append(Self.purchase(transaction)) }
        return found
    }

    func updates() -> AsyncStream<StorePurchase> {
        AsyncStream { continuation in
            let task = Task {
                for await case let .verified(transaction) in Transaction.updates {
                    continuation.yield(Self.purchase(transaction))
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func sync() async throws {
        try await AppStore.sync()
    }

    private static func purchase(_ transaction: Transaction) -> StorePurchase {
        StorePurchase(
            transactionID: String(transaction.id), productID: transaction.productID,
            appAccountToken: transaction.appAccountToken
        ) {
            await transaction.finish()
        }
    }
}
