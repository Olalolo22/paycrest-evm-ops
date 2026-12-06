import { parseAbi } from "viem";

/** Public EVM ABI surface for Paycrest Gateway contracts. */
export const GATEWAY_ABI = parseAbi([
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function paused() view returns (bool)",
  "function getAggregator() view returns (address)",
  "function isTokenSupported(address _token) view returns (bool)",
  "function getTokenFeeSettings(address _token) view returns ((uint256 senderToProvider, uint256 providerToAggregator, uint256 senderToTreasury, uint256 providerToTreasury))",
  "function getOrderInfo(bytes32 _orderId) view returns ((address sender, address token, address senderFeeRecipient, uint256 senderFee, uint256 protocolFee, bool isFulfilled, bool isRefunded, address refundAddress, uint96 currentBPS, uint256 amount))",
  "function createOrder(address _token, uint256 _amount, uint96 _rate, address _senderFeeRecipient, uint256 _senderFee, address _refundAddress, string _messageHash) returns (bytes32 orderId)",
  "function settleIn(bytes32 _orderId, address _token, uint256 _amount, address _senderFeeRecipient, uint96 _senderFee, address _recipient, uint96 _rate, uint64 _rebatePercent) returns (bool)",
  "event OrderCreated(address indexed sender, address indexed token, uint256 indexed amount, uint256 protocolFee, bytes32 orderId, uint256 rate, string messageHash)",
  "event SettleOut(bytes32 indexed splitOrderId, bytes32 indexed orderId, address indexed liquidityProvider, uint64 settlePercent, uint64 rebatePercent)",
  "event OrderRefunded(uint256 fee, bytes32 indexed orderId)",
  "event SettleIn(bytes32 indexed orderId, address indexed liquidityProvider, address indexed recipient, uint256 amount, address token, uint256 aggregatorFee, uint256 rate, uint64 rebatePercent)",
  "event SenderFeeTransferred(address indexed sender, uint256 indexed amount)",
]);

/** Minimal ERC-20 ABI surface. */
export const ERC20_ABI = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

/** Public ABI surface for BatchCallAndSponsor (EIP-7702 delegate). */
export const BATCH_CALL_AND_SPONSOR_ABI = parseAbi([
  "function nonce() view returns (uint256)",
  "function execute((address to, uint256 value, bytes data)[] calls, uint256 deadline, bytes signature) payable",
]);
