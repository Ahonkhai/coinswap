// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Minimal token standing in for USDC/USDT (6 decimals) or SHIB/DAI/BSC-USDT (18) in local tests.
contract MockUSD {
    string public name = "Mock USD";
    string public symbol = "mUSD";
    uint8 public decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor(uint8 decimals_) {
        decimals = decimals_;
    }

    function mint(address to, uint256 value) external {
        balanceOf[to] += value;
        totalSupply += value;
        emit Transfer(address(0), to, value);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        require(balanceOf[msg.sender] >= value, "balance");
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }
}
